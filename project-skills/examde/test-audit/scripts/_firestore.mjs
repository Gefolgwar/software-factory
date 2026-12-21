/**
 * Спільний доступ до Firestore проєкту examde-e99ba через REST v1
 * (examde-4bb61 призупинено).
 *
 * Автентифікація (у порядку перевірки):
 *   1. Змінна середовища GOOGLE_ACCESS_TOKEN
 *   2. Refresh-токен Firebase CLI (~/.config/configstore/firebase-tools.json)
 *
 * Правила Firestore не пропускають анонімний доступ, тому токен обов'язковий.
 * Запис виконується повним PUT документа (семантика set()), без updateMask —
 * dot-шляхи типу "blocks.0..." перетворюють масиви на map і втрачають дані.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const PROJECT_ID = "examde-e99ba";
export const TESTS_COLLECTION = "tests";

const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

const FIREBASE_CLIENT_ID =
  "563584335869-fgrhgmd47bqnekij5i8b5pr03ho849e6.apps.googleusercontent.com";
const FIREBASE_CLIENT_SECRET = "j9iVZfS8kkCEFUPaAeJV0sAi";

export async function getAccessToken() {
  if (process.env.GOOGLE_ACCESS_TOKEN) return process.env.GOOGLE_ACCESS_TOKEN;

  const cfgPath = join(
    process.env.HOME || process.env.USERPROFILE,
    ".config",
    "configstore",
    "firebase-tools.json",
  );
  const cfg = JSON.parse(await readFile(cfgPath, "utf-8"));
  if (!cfg.tokens?.refresh_token) {
    throw new Error(
      `Немає refresh-токена у ${cfgPath}. Виконайте "firebase login" або задайте GOOGLE_ACCESS_TOKEN.`,
    );
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: FIREBASE_CLIENT_ID,
      client_secret: FIREBASE_CLIENT_SECRET,
      refresh_token: cfg.tokens.refresh_token,
    }),
  });
  if (!res.ok) throw new Error(`Оновлення токена не вдалося: ${res.status}`);
  return (await res.json()).access_token;
}

/** Розгортає типізоване значення Firestore REST у звичайний JS. */
export function unwrapFirestore(val) {
  if (val === null || typeof val !== "object") return val;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return parseInt(val.integerValue, 10);
  if ("doubleValue" in val) return parseFloat(val.doubleValue);
  if ("booleanValue" in val) return val.booleanValue;
  if ("nullValue" in val) return null;
  if ("timestampValue" in val) return val.timestampValue;
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(unwrapFirestore);
  if ("mapValue" in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = unwrapFirestore(v);
    }
    return out;
  }
  if ("fields" in val && typeof val.fields === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val.fields)) out[k] = unwrapFirestore(v);
    return out;
  }
  if (Array.isArray(val)) return val.map(unwrapFirestore);
  const out = {};
  for (const [k, v] of Object.entries(val)) out[k] = unwrapFirestore(v);
  return out;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "string") return { stringValue: val };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

/**
 * Серіалізує документ. Поле `id` навмисно пропускається: ідентифікатор тесту —
 * це шлях документа (у застосунку getTest повертає `{ id: snapshot.id, ...data }`),
 * а saveTest/importTest теж зрізають `id` перед записом.
 */
export function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "id") continue;
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export async function getTestDoc(token, id) {
  const res = await fetch(`${BASE}/${TESTS_COLLECTION}/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Читання ${id} не вдалося (${res.status}): ${await res.text()}`);
  const json = await res.json();
  return unwrapFirestore(json.fields || {});
}

/**
 * Запис документа без updateMask. Для НЕІСНУЮЧОЇ цілі це чистий set(): документ
 * створюється рівно з переданих полів. Саме тому create_copy.mjs відмовляється
 * писати в уже наявний id — інакше PATCH домержив би поля поверх старого документа.
 */
export async function putTestDoc(token, id, obj) {
  const res = await fetch(`${BASE}/${TESTS_COLLECTION}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields: toFirestoreFields(obj) }),
  });
  if (!res.ok) throw new Error(`Запис ${id} не вдалося (${res.status}): ${await res.text()}`);
  return res.json();
}
