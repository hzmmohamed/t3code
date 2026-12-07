import { DEFAULT_READ_ALOUD_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { ReadAloudSettingsSection } from "./ReadAloudSettingsSection";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const id = EnvironmentId.make("old-host");

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useEnvironments: () => ({ presentationById: new Map(), environments: [] }),
  usePrimaryEnvironmentId: () => id,
}));
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useServerConfigs: () =>
    new Map([[id, { environment: { capabilities: { spokenReplies: false } } }]]),
}));

const WARNING = "This environment can't be told you're driving. Update it to the latest version.";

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

it("driving mode switch warns on an environment without spoken replies", async () => {
  await withSettings({ provider: "system" }, async (screen) => {
    const toggle = screen.getByRole("switch", { name: "Driving mode" });
    await expect.element(toggle).toBeEnabled();
    await expect.element(screen.getByText(WARNING)).not.toBeInTheDocument();
    await toggle.click();
    await expect.element(screen.getByText(WARNING)).toBeVisible();
    expect(getClientSettings().drivingMode).toBe(true);
  });
});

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
