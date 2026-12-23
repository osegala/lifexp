import { create } from "axios";
import { environment } from "../config/environment";
import { bannerClientHeaders } from "../ads/banner-client";
import { apiRoutes } from "./routes";
export { apiError } from "./errors";

export const API_BASE_URL = environment.apiUrl;

export const api = create({
  baseURL: API_BASE_URL,
  timeout: 20_000,
});

// Cover session/billing refreshes and banner-policy reads with the same native identity.
api.interceptors.request.use(config => {
  if (config.url === apiRoutes.entitlements && (config.method ?? "get").toLowerCase() === "get") {
    config.headers.delete("X-Evrenthia-Banner-Client");
    for (const [name, value] of Object.entries(bannerClientHeaders())) config.headers.set(name, value);
  }
  return config;
});
