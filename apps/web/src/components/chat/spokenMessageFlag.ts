import { getClientSettings } from "../../hooks/useSettings";

/** Marks a user message as sent while Driving mode is on; absent otherwise, as before. */
export function spokenMessageFlag(): { readonly spoken?: true } {
  return getClientSettings().drivingMode ? { spoken: true } : {};
}
