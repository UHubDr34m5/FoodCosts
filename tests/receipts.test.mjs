import test from "node:test"
import assert from "node:assert/strict"
import {parseReceipt} from "../assets/receipt-reader.js"
import {revise, adjustedLegacy, monthlyTrend} from "../assets/monthly-data.js"

test("split lines, full width, same product twice, screenshot overlap", () => {
  const {receipt, estimated} = parseReceipt([
    "カスミ越谷店\n2026年5月2日 9:45\n牛乳\n２個 × ￥１９８\n牛乳 ２×¥198\n食パン 1x150",
    "食パン 1x150\n卵 200円\nまとめ値引 -¥2\n小計\n¥1,140\n消費税 ¥91\n合計 ¥1,231\nポイント支払 ¥20"
  ], String)
  assert.deepEqual(receipt.items.map(x=>[x.name,x.quantity,x.unitPriceExTax]),
    [["牛乳",2,198],["牛乳",2,198],["食パン",1,150],["卵",1,200]])
  assert.deepEqual([receipt.date,receipt.time,receipt.subtotal,receipt.tax,receipt.total,receipt.discount,receipt.pointsPaid],
    ["2026-05-02","09:45",1140,91,1231,-2,20])
  assert.deepEqual(estimated,[])
})

test("invalid date and estimated amounts flagged, explicit zero tax retained",()=>{
  const {receipt,estimated}=parseReceipt(["2026/2/30\n食パン 1×¥1 5 0\n税額 0円"],String,new Date(2026,4,1))
  assert.equal(receipt.date,"2026-05-01")
  assert.equal(receipt.total,150)
  assert.deepEqual(estimated,["購入日","小計","税込合計"])
})

test("moving a legacy purchase and editing again adjusts both months once",()=>{
  const base={"2026-08":{total:1500,categories:{パン:1000}}}
  const original={id:"abc",createdAt:"original",date:"2026-08-16",total:540,includedInLegacy:true,
    items:[{category:"パン",quantity:2,unitPriceExTax:250}]}
  const edited=revise(original,{...original,date:"2026-09-02",total:650})
  const again=revise(edited,{...edited,total:648,createdAt:"changed"})
  const adjusted=adjustedLegacy(base,[again])
  assert.equal(again.createdAt,"original")
  assert.equal(adjusted["2026-08"].categories.パン,500)
  assert.deepEqual(monthlyTrend(adjusted,[again],"2026-09").map(m=>m.total),[960,648])
  assert.equal(base["2026-08"].total,1500)
})
