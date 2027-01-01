// A random UUID. crypto.randomUUID needs a secure page, so there is a fallback.
export function newUuid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const VISITOR_KEY = "agentguard-visitor";
let memoryVisitorId = "";

// One random id per browser, kept after signing out, so a visitor who signs in as the manager and then as the admin
// finds the same practice company. It says nothing about the person. Blocked storage falls back to memory.
export function getVisitorId() {
  try {
    const saved = window.localStorage.getItem(VISITOR_KEY);
    if (saved) return saved;
    const created = memoryVisitorId || newUuid();
    window.localStorage.setItem(VISITOR_KEY, created);
    return created;
  } catch {
    memoryVisitorId = memoryVisitorId || newUuid();
    return memoryVisitorId;
  }
}
