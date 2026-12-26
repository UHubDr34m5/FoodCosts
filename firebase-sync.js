import { initializeApp } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js";
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";
import {
  collection,
  doc,
  getDocs,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCJEkwCKZX7skSKyQIxNkgMqy3i1IqUPkQ",
  authDomain: "foodcosts-yusuke-20260824.firebaseapp.com",
  projectId: "foodcosts-yusuke-20260824",
  storageBucket: "foodcosts-yusuke-20260824.firebasestorage.app",
  messagingSenderId: "108152449993",
  appId: "1:108152449993:web:904ff4986d354d70abd618",
};

const DATA_KEY = "futari-food-budget-v1";
const ACCOUNT_KEY = "futari-food-budget-account-v1";
const APP_MODULE = "./assets/index-mHUPvJV9.js?v=20261226-restore2";
const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

const originalSetItem = Storage.prototype.setItem;
const originalRemoveItem = Storage.prototype.removeItem;
let activeUser = null;
let receiptsRef = null;
let cloudSignatures = new Map();
let syncReady = false;
let syncTimer = null;
let pendingLocalValue = null;
let syncChain = Promise.resolve();
let remoteApplyTimer = null;
let accountStatus = "同期済み";

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function cleanReceipt(receipt) {
  if (!receipt || typeof receipt !== "object") return null;
  const clean = JSON.parse(JSON.stringify(receipt));
  if (!clean.id) clean.id = crypto.randomUUID();
  clean.id = String(clean.id);
  return clean;
}

function normalizeReceipts(value) {
  const list = Array.isArray(value) ? value : [];
  const unique = new Map();
  list.forEach((receipt) => {
    const clean = cleanReceipt(receipt);
    if (clean) unique.set(clean.id, clean);
  });
  return [...unique.values()];
}

function readLocalReceipts() {
  try {
    const raw = window.localStorage.getItem(DATA_KEY);
    return raw ? normalizeReceipts(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function accountDataKey(userId) {
  return `${DATA_KEY}:${userId}`;
}

function selectLocalDataForUser(user) {
  const boundUserId = window.localStorage.getItem(ACCOUNT_KEY);
  const currentRaw = window.localStorage.getItem(DATA_KEY);

  if (!boundUserId || boundUserId === user.uid) {
    originalSetItem.call(window.localStorage, ACCOUNT_KEY, user.uid);
    if (currentRaw) originalSetItem.call(window.localStorage, accountDataKey(user.uid), currentRaw);
    return readLocalReceipts();
  }

  if (currentRaw) {
    originalSetItem.call(window.localStorage, accountDataKey(boundUserId), currentRaw);
  }
  const nextRaw = window.localStorage.getItem(accountDataKey(user.uid));
  if (nextRaw) {
    originalSetItem.call(window.localStorage, DATA_KEY, nextRaw);
  } else {
    originalRemoveItem.call(window.localStorage, DATA_KEY);
  }
  originalSetItem.call(window.localStorage, ACCOUNT_KEY, user.uid);
  return readLocalReceipts();
}

function receiptSignature(receipt) {
  return stableStringify(receipt);
}

function stateSignature(receipts) {
  return normalizeReceipts(receipts)
    .map((receipt) => `${receipt.id}:${receiptSignature(receipt)}`)
    .sort()
    .join("|");
}

function sortReceipts(receipts) {
  return [...receipts].sort((a, b) => {
    const createdCompare = String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    if (createdCompare) return createdCompare;
    return String(b.date || "").localeCompare(String(a.date || ""));
  });
}

function documentId(receiptId) {
  return encodeURIComponent(receiptId).slice(0, 1400);
}

function setStatus(message, kind = "ok") {
  accountStatus = message;
  const status = document.querySelector("[data-sync-status]");
  if (status) {
    status.textContent = message;
    status.dataset.kind = kind;
  }
}

function renderGate() {
  let gate = document.getElementById("cloud-auth-gate");
  if (!gate) {
    gate = document.createElement("section");
    gate.id = "cloud-auth-gate";
    gate.setAttribute("aria-live", "polite");
    document.body.prepend(gate);
  }
  return gate;
}

function showLoading(message = "データを安全に読み込んでいます…") {
  const gate = renderGate();
  gate.hidden = false;
  gate.innerHTML = `
    <div class="cloud-auth-card cloud-auth-loading">
      <div class="cloud-brand-mark" aria-hidden="true">食</div>
      <p class="cloud-eyebrow">FOOD COSTS</p>
      <h1>ふたりの食費管理</h1>
      <div class="cloud-spinner" aria-hidden="true"></div>
      <p class="cloud-auth-message">${message}</p>
    </div>`;
}

function authErrorMessage(error) {
  const code = error?.code || "";
  if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) {
    return "ログインがキャンセルされました。もう一度お試しください。";
  }
  if (code.includes("network-request-failed")) {
    return "通信できませんでした。接続を確認して、もう一度お試しください。";
  }
  if (code.includes("unauthorized-domain")) {
    return "このページからのログインが許可されていません。管理者へご連絡ください。";
  }
  return "ログインできませんでした。時間をおいて、もう一度お試しください。";
}

function showLogin(message = "同じGoogleアカウントでログインすると、スマホとPCのデータが自動でそろいます。") {
  const gate = renderGate();
  gate.hidden = false;
  gate.innerHTML = `
    <div class="cloud-auth-card">
      <div class="cloud-brand-mark" aria-hidden="true">食</div>
      <p class="cloud-eyebrow">FOOD COSTS</p>
      <h1>ふたりの食費管理</h1>
      <p class="cloud-auth-lead">${message}</p>
      <button type="button" class="google-login-button" data-google-login>
        <span class="google-g" aria-hidden="true">G</span>
        Googleアカウントでログイン
      </button>
      <p class="cloud-privacy">登録した食費データは、ログインした本人だけが閲覧できます。<br class="mobile-break">レシート画像の読み取りはこれまでどおり端末内で行います。</p>
      <p class="cloud-auth-error" data-auth-error role="alert"></p>
    </div>`;

  gate.querySelector("[data-google-login]").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const errorBox = gate.querySelector("[data-auth-error]");
    button.disabled = true;
    button.textContent = "Googleログインを開いています…";
    errorBox.textContent = "";
    try {
      const result = await signInWithPopup(auth, googleProvider);
      await startAuthenticatedApp(result.user);
    } catch (error) {
      if (error?.code?.includes("popup-blocked")) {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      errorBox.textContent = authErrorMessage(error);
      button.disabled = false;
      button.innerHTML = '<span class="google-g" aria-hidden="true">G</span>Googleアカウントでログイン';
    }
  });
}

function showFatal(message) {
  const gate = renderGate();
  gate.hidden = false;
  gate.innerHTML = `
    <div class="cloud-auth-card">
      <div class="cloud-brand-mark" aria-hidden="true">食</div>
      <p class="cloud-eyebrow">SYNC ERROR</p>
      <h1>同期の準備に失敗しました</h1>
      <p class="cloud-auth-lead">${message}</p>
      <button type="button" class="google-login-button" data-reload>再読み込みする</button>
    </div>`;
  gate.querySelector("[data-reload]").addEventListener("click", () => window.location.reload());
}

function hideGate() {
  const gate = document.getElementById("cloud-auth-gate");
  if (gate) gate.hidden = true;
  document.body.dataset.cloudReady = "true";
}

function parseCloudSnapshot(snapshot) {
  const receipts = [];
  const signatures = new Map();
  snapshot.forEach((entry) => {
    const receipt = cleanReceipt(entry.data()?.payload);
    if (!receipt) return;
    receipts.push(receipt);
    signatures.set(receipt.id, receiptSignature(receipt));
  });
  return { receipts: sortReceipts(receipts), signatures };
}

async function commitOperations(operations) {
  for (let start = 0; start < operations.length; start += 400) {
    const batch = writeBatch(db);
    operations.slice(start, start + 400).forEach((operation) => {
      if (operation.type === "set") {
        batch.set(operation.ref, operation.data);
      } else {
        batch.delete(operation.ref);
      }
    });
    await batch.commit();
  }
}

async function syncLocalReceipts(receipts) {
  if (!activeUser || !receiptsRef) return;
  const local = normalizeReceipts(receipts);
  const localById = new Map(local.map((receipt) => [receipt.id, receipt]));
  const operations = [];

  localById.forEach((receipt, id) => {
    const signature = receiptSignature(receipt);
    if (cloudSignatures.get(id) !== signature) {
      operations.push({
        type: "set",
        ref: doc(receiptsRef, documentId(id)),
        data: {
          payload: receipt,
          updatedAt: serverTimestamp(),
        },
      });
    }
  });

  cloudSignatures.forEach((_signature, id) => {
    if (!localById.has(id)) {
      operations.push({ type: "delete", ref: doc(receiptsRef, documentId(id)) });
    }
  });

  if (!operations.length) {
    setStatus(navigator.onLine ? "同期済み" : "オフライン", navigator.onLine ? "ok" : "warn");
    return;
  }

  setStatus("同期中…", "working");
  await commitOperations(operations);
  cloudSignatures = new Map(local.map((receipt) => [receipt.id, receiptSignature(receipt)]));
  setStatus(navigator.onLine ? "同期済み" : "保存待ち", navigator.onLine ? "ok" : "warn");
}

function queueLocalSync(rawValue) {
  if (!syncReady) return;
  pendingLocalValue = rawValue;
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    const value = pendingLocalValue;
    pendingLocalValue = null;
    let receipts = [];
    try {
      receipts = value ? normalizeReceipts(JSON.parse(value)) : [];
    } catch {
      return;
    }
    syncChain = syncChain
      .then(() => syncLocalReceipts(receipts))
      .catch(() => {
        setStatus("同期待ち", "warn");
      });
  }, 350);
}

Storage.prototype.setItem = function patchedSetItem(key, value) {
  const result = originalSetItem.call(this, key, value);
  if (this === window.localStorage && key === DATA_KEY) {
    if (activeUser) {
      originalSetItem.call(window.localStorage, ACCOUNT_KEY, activeUser.uid);
      originalSetItem.call(window.localStorage, accountDataKey(activeUser.uid), value);
    }
    queueLocalSync(value);
  }
  return result;
};

Storage.prototype.removeItem = function patchedRemoveItem(key) {
  const result = originalRemoveItem.call(this, key);
  if (this === window.localStorage && key === DATA_KEY) {
    if (activeUser) originalRemoveItem.call(window.localStorage, accountDataKey(activeUser.uid));
    queueLocalSync(null);
  }
  return result;
};

function writeLocalReceipts(receipts) {
  const value = JSON.stringify(sortReceipts(receipts));
  originalSetItem.call(window.localStorage, DATA_KEY, value);
  if (activeUser) {
    originalSetItem.call(window.localStorage, ACCOUNT_KEY, activeUser.uid);
    originalSetItem.call(window.localStorage, accountDataKey(activeUser.uid), value);
  }
}

function renderRemoteUpdateNotice(receipts) {
  let notice = document.getElementById("cloud-update-notice");
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "cloud-update-notice";
    document.body.append(notice);
  }
  notice.innerHTML = `
    <div>
      <strong>ほかの端末でデータが更新されました</strong>
      <span>入力中の内容を守るため、確認後に反映します。</span>
    </div>
    <button type="button">更新を反映</button>`;
  notice.querySelector("button").addEventListener("click", () => {
    writeLocalReceipts(receipts);
    window.location.reload();
  });
}

function applyRemoteReceipts(receipts) {
  if (stateSignature(receipts) === stateSignature(readLocalReceipts())) return;
  const hasUnsavedWork = Boolean(document.querySelector(".review-layout, .selected-files"));
  if (hasUnsavedWork) {
    renderRemoteUpdateNotice(receipts);
    return;
  }
  writeLocalReceipts(receipts);
  window.location.reload();
}

function watchRemoteChanges() {
  onSnapshot(
    receiptsRef,
    { includeMetadataChanges: true },
    (snapshot) => {
      const remote = parseCloudSnapshot(snapshot);
      cloudSignatures = remote.signatures;
      if (snapshot.metadata.hasPendingWrites) return;
      window.clearTimeout(remoteApplyTimer);
      remoteApplyTimer = window.setTimeout(() => applyRemoteReceipts(remote.receipts), 250);
      setStatus(snapshot.metadata.fromCache && !navigator.onLine ? "オフライン" : "同期済み", snapshot.metadata.fromCache && !navigator.onLine ? "warn" : "ok");
    },
    () => setStatus("同期待ち", "warn"),
  );
}

async function prepareInitialData(user) {
  receiptsRef = collection(db, "users", user.uid, "receipts");
  const local = selectLocalDataForUser(user);
  const snapshot = await getDocs(receiptsRef);
  const remote = parseCloudSnapshot(snapshot);
  cloudSignatures = remote.signatures;

  if (!remote.receipts.length) {
    if (local.length) await syncLocalReceipts(local);
    return;
  }

  const merged = new Map(remote.receipts.map((receipt) => [receipt.id, receipt]));
  local.forEach((receipt) => {
    if (!merged.has(receipt.id)) merged.set(receipt.id, receipt);
  });
  const mergedReceipts = sortReceipts([...merged.values()]);
  writeLocalReceipts(mergedReceipts);

  if (mergedReceipts.length > remote.receipts.length) {
    await syncLocalReceipts(mergedReceipts);
  }
}

function initialsFor(user) {
  const source = user.displayName || user.email || "G";
  return source.trim().slice(0, 1).toUpperCase();
}

function mountAccountControls(user) {
  const mount = () => {
    const topbar = document.querySelector(".topbar");
    if (!topbar || document.getElementById("cloud-account")) return false;

    const wrapper = document.createElement("div");
    wrapper.id = "cloud-account";
    wrapper.className = "cloud-account";
    wrapper.innerHTML = `
      <button type="button" class="cloud-account-toggle" aria-expanded="false" aria-label="アカウントと同期状態を表示">
        <span>${initialsFor(user)}</span>
        <i data-sync-dot aria-hidden="true"></i>
      </button>
      <div class="cloud-account-menu" hidden>
        <p class="cloud-account-label">ログイン中</p>
        <strong>${escapeHtml(user.displayName || "Googleアカウント")}</strong>
        <small>${escapeHtml(user.email || "")}</small>
        <div class="cloud-sync-line"><i aria-hidden="true"></i><span data-sync-status data-kind="ok">${accountStatus}</span></div>
        <button type="button" class="cloud-signout">ログアウト</button>
      </div>`;
    topbar.append(wrapper);

    const toggle = wrapper.querySelector(".cloud-account-toggle");
    const menu = wrapper.querySelector(".cloud-account-menu");
    toggle.addEventListener("click", () => {
      const nextOpen = menu.hidden;
      menu.hidden = !nextOpen;
      toggle.setAttribute("aria-expanded", String(nextOpen));
    });
    wrapper.querySelector(".cloud-signout").addEventListener("click", async () => {
      await signOut(auth);
      window.location.reload();
    });
    document.addEventListener("click", (event) => {
      if (!wrapper.contains(event.target)) {
        menu.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
      }
    });
    return true;
  };

  if (mount()) return;
  const observer = new MutationObserver(() => {
    if (mount()) observer.disconnect();
  });
  observer.observe(document.getElementById("root"), { childList: true, subtree: true });
}

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = value;
  return element.innerHTML;
}

async function startAuthenticatedApp(user) {
  if (activeUser) return;
  activeUser = user;
  showLoading("クラウドの食費データと照合しています…");
  try {
    await prepareInitialData(user);
    syncReady = true;
    watchRemoteChanges();
    await import(APP_MODULE);
    hideGate();
    mountAccountControls(user);
  } catch (error) {
    console.error("FoodCosts cloud sync initialization failed", error);
    showFatal("通信状態を確認して、再読み込みしてください。端末内の既存データは消えていません。");
  }
}

window.addEventListener("online", () => {
  setStatus("同期中…", "working");
  queueLocalSync(window.localStorage.getItem(DATA_KEY));
});
window.addEventListener("offline", () => setStatus("オフライン", "warn"));

async function bootstrap() {
  showLoading();
  try {
    await setPersistence(auth, browserLocalPersistence);
    await getRedirectResult(auth);
    const user = await new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      unsubscribe = onAuthStateChanged(
        auth,
        (currentUser) => {
          unsubscribe();
          resolve(currentUser);
        },
        reject,
      );
    });
    if (user) {
      await startAuthenticatedApp(user);
    } else {
      showLogin();
    }
  } catch (error) {
    showLogin(authErrorMessage(error));
  }
}

bootstrap();
