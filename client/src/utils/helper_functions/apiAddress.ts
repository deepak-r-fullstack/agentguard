// Where agents reach AgentGuard: the same site this page came from, unless the API lives on its own address.
// new URL() also turns a path such as "/api" into a full address an agent can use.
export const API_ADDRESS = new URL(import.meta.env.VITE_API_URL || "/api", window.location.origin).href.replace(/\/$/, "");
