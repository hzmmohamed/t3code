import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { ReadAloudSettingsSection } from "./ReadAloudSettingsSection";
import { SettingsScopeProvider } from "./SettingsScopeContext";

async function withSettings(
  readAloud: Partial<typeof DEFAULT_READ_ALOUD_SETTINGS>,
  body: (screen: Awaited<ReturnType<typeof render>>) => Promise<void>,
  drivingMode = false,
) {
  const previous = getClientSettings();
  await updateClientSettings({
    readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, ...readAloud },
    drivingMode,
  });
  try {
    await using screen = await render(
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <ReadAloudSettingsSection />
      </SettingsScopeProvider>,
    );
    await body(screen);
  } finally {
    await updateClientSettings({
      readAloud: previous.readAloud,
      drivingMode: previous.drivingMode,
    });
  }
}

it("driving mode switch is disabled while read aloud is off", async () => {
  await withSettings({ provider: "off" }, async (screen) => {
    await expect.element(screen.getByRole("switch", { name: "Driving mode" })).toBeDisabled();
  });
});

it("checked driving mode switch stays enabled when read aloud is off", async () => {
  await withSettings(
    { provider: "off" },
    async (screen) => {
      const toggle = screen.getByRole("switch", { name: "Driving mode" });
      await expect.element(toggle).toBeEnabled();
      await expect.element(toggle).toBeChecked();
      await toggle.click();
      expect(getClientSettings().drivingMode).toBe(false);
      await expect.element(toggle).toBeDisabled();
    },
    true,
  );
});
