const normalize = text => text.normalize("NFKC").replace(/[\\￥]/g, "¥").replace(/[−ー‐](?=¥)/g, "-")
const money = str => Number(str.replaceAll(",", ""))
const summary = /^(小計|合計|消費税|税額|値引|まとめ値引|ポイント|対象金額|支払|税込|お預|お釣|明細|SoftBank|レジ|現金|クレジット|お買上|購入日時)/i

function readPage(text) {
  const rows = []
  let previous = ""
  for (const raw of normalize(text).split(/\r?\n/)) {
    const line = raw.trim().replace(/\s+/g, " ").replace(/^(NO IMAGE|NOIMAGE|画像なし)\s*/i,"")
    if (!line) continue
    const compact = line.replaceAll(" ", "")
    if (summary.test(compact)) {
      const taxPrice = compact.match(/^税込(?:価格)?[:¥(]*([0-9,]+)/)
      if (taxPrice && rows.length) rows.at(-1).taxIncludedPrice = money(taxPrice[1])
      previous = ""
      continue
    }
    // Keep the space before quantity so product sizes like 500g and 10枚 survive.
    const priced = line.replace(/(¥|[×xX])\s*([\d, ]+)/g, (_, symbol, digits) => symbol + digits.replaceAll(" ", ""))
    const match = priced.match(/^(.*?)\s*(?:\(?\s*([0-9Il|]{1,3})\s*(?:個|点)?\s*[xX×✕✖*メ]\s*(?:単価|税抜|@|\()?\s*¥?\s*|(?:¥\s*|(?=\d[\d,]*\s*円$)))(\d[\d,]{0,8})\s*円?\s*\)?\s*[*※軽]?$/)
    if (!match) {
      previous = /[ぁ-んァ-ヶ一-龠A-Za-z]/.test(line) && !/店$|購入履歴|電話|TEL|[¥:]/.test(line) ? line : ""
      continue
    }
    const name = (match[1].trim() || previous).replace(/^[^0-9A-Za-zぁ-んァ-ヶ一-龠々]+/, "").replace(/\s+/g,"")
    previous = ""
    const quantity = Number((match[2] || "1").replace(/[Il|]/g,"1"))
    const unitPriceExTax = money(match[3])
    if (!quantity || !unitPriceExTax || !/[ぁ-んァ-ヶ一-龠A-Za-z]/.test(name) || /合計|支払|ポイント|値引|税額|対象|割引|残高|お会計|[¥×]/.test(name)) continue
    rows.push({name, quantity, unitPriceExTax})
  }
  return rows
}

export function parseReceipt(pages, classify, now = new Date()) {
  const lines = normalize(pages.join("\n")).split(/\r?\n/).map(l => l.replace(/\s/g,"")).filter(Boolean)
  const amount = pattern => {
    for (const [index,line] of lines.entries()) {
      if (!pattern.test(line)) continue
      const value = line.match(/([\d,]+)円?$/) ?? lines[index+1]?.match(/^[-¥]*([\d,]+)円?$/)
      if (value) return money(value[1])
    }
  }
  const items = []
  for (const page of pages) {
    const rows = readPage(page)
    // Only collapse an overlapping suffix/prefix across screenshots.
    let overlap = Math.min(items.length, rows.length)
    for (; overlap; overlap--) {
      if (rows.slice(0,overlap).every((row,i) => {
        const old = items[items.length-overlap+i]
        return old.name === row.name && old.quantity === row.quantity && old.unitPriceExTax === row.unitPriceExTax
      })) break
    }
    for (const row of rows.slice(overlap)) items.push({...row, id:crypto.randomUUID(), category:classify(row.name)})
  }
  const dateLine = lines.find(l => /20\d\d[年/.-]\d{1,2}[月/.-]\d{1,2}/.test(l))
  const parts = dateLine?.match(/(20\d\d)[年/.-](\d{1,2})[月/.-](\d{1,2})/)
  const pad = n => String(n).padStart(2,"0")
  const stamp = d => [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join("-")
  const date = parts && [parts[1],pad(parts[2]),pad(parts[3])].join("-")
  const valid = date && stamp(new Date(date+"T12:00:00")) === date
  const clock = (dateLine?.split(parts[0])[1] || "").match(/([01]?\d|2[0-3]):([0-5]\d)/) ??
    lines.join("\n").match(/(?:^|\D)([01]?\d|2[0-3]):([0-5]\d)/)
  let store = lines.find(l => /^.{1,35}店$/.test(l) && !/¥/.test(l))?.replace(/^KASUMI/i,"カスミ ")
  if (lines.some(l => /カスミ|KASUMI/i.test(l))) {
    if (lines.some(l => /レイクタウン/.test(l))) store = "カスミ FS越谷レイクタウン店"
    store ||= "カスミ"
  }
  const discount = -Math.abs(amount(/値引/) ?? 0)
  const printed = amount(/^小計/) ?? amount(/対象金額/)
  const subtotal = printed ?? items.reduce((sum,row)=>sum+row.quantity*row.unitPriceExTax,discount)
  const billed = amount(/^(?:税込)?合計|^お会計/)
  const tax = amount(/^消費税合計|^税額/) ?? amount(/^消費税/) ?? (billed >= subtotal ? billed-subtotal : Math.round(subtotal*.08))
  const estimated = [!valid && "購入日", printed == null && "小計", billed == null && "税込合計"].filter(Boolean)
  return {estimated, receipt:{id:crypto.randomUUID(), date:valid ? date : stamp(now), time:clock && clock[1] ? pad(clock[1])+":"+clock[2] : undefined,
    store:store || "店舗未登録", subtotal, tax, discount, pointsPaid:amount(/ポイント支払/) ?? 0,
    total:billed ?? subtotal+tax, items, source:"OCR", createdAt:now.toISOString()}}
}

export async function recognizePage(worker, imageUrl, modes) {
  const img = new Image()
  img.src = imageUrl
  await img.decode()
  const scale = Math.min(2, 1500/img.width, 5200/img.height)
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(img.width*scale)
  canvas.height = Math.round(img.height*scale)
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = "white"
  ctx.fillRect(0,0,canvas.width,canvas.height)
  ctx.filter = "grayscale(1) contrast(1.35)"
  ctx.drawImage(img,0,0,canvas.width,canvas.height)
  const read = async (input, mode) => {
    await worker.setParameters({tessedit_pageseg_mode:mode})
    return (await worker.recognize(input)).data
  }
  const first = await read(canvas,modes.SINGLE_COLUMN)
  const count = readPage(first.text).length
  if (count && first.confidence >= 75 && count >= (first.text.match(/[×xX]/g)||[]).length) return first.text
  try {
    const retry = await read(scale < 1 ? canvas : imageUrl,modes.SINGLE_BLOCK)
    const score = data => readPage(data.text).length*100 + data.confidence
    return score(retry)>score(first) ? retry.text : first.text
  } catch {
    return first.text
  }
}
