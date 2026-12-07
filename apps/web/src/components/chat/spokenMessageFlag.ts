import { getClientSettings } from "../../hooks/useSettings";

/**
 * Marks a user message as sent while Driving mode is on; absent otherwise, as before.
 * Driving mode needs a speech provider, so turning read aloud off ends it for sending too.
 */
export function spokenMessageFlag(): { readonly spoken?: true } {
  const { drivingMode, readAloud } = getClientSettings();
  return drivingMode && readAloud.provider !== "off" ? { spoken: true } : {};
}
