import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HomeAssistantEntityInformation,
  LightDeviceColorMode,
} from "@home-assistant-matter-hub/common";
import { Environment, VariableService } from "@matter/general";
import { Endpoint, type FabricIndex, VendorId } from "@matter/main";
import { OnOffServer } from "@matter/main/behaviors";
import { ServerNode } from "@matter/main/node";
import { FabricManager } from "@matter/main/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeDataProvider } from "../../../../services/bridges/bridge-data-provider.js";
import {
  type HomeAssistantAction,
  HomeAssistantActions,
} from "../../../../services/home-assistant/home-assistant-actions.js";
import { HomeAssistantConfig } from "../../../../services/home-assistant/home-assistant-config.js";
import { AggregatorEndpoint } from "../../aggregator-endpoint.js";
import { LightDevice } from "./index.js";

let dir: string;
let env: Environment;
let calls: HomeAssistantAction[];
let counter = 0;
let server: ServerNode | undefined;
let currentVendorId: number | undefined;

function setupEnv(alexaTurnOnOnColor: boolean) {
  dir = mkdtempSync(join(tmpdir(), "hamh-alexa-color-"));
  env = new Environment("test", Environment.default);
  env.get(VariableService).set("storage.path", dir);
  calls = [];
  currentVendorId = 4631; // Amazon Alexa
  env.set(HomeAssistantActions, {
    call(action: HomeAssistantAction) {
      calls.push(action);
    },
    // biome-ignore lint/suspicious/noExplicitAny: test stub
  } as any);
  env.set(
    BridgeDataProvider,
    new BridgeDataProvider({
      id: "b",
      name: "b",
      port: 0,
      filter: { include: [], exclude: [], includeMode: "any" },
      featureFlags: { alexaTurnOnOnColor },
      basicInformation: {
        vendorId: 0xfff1,
        vendorName: "t",
        productName: "t",
        productLabel: "t",
        hardwareVersion: 1,
        softwareVersion: 1,
        // biome-ignore lint/suspicious/noExplicitAny: test fixture
      } as any,
      // biome-ignore lint/suspicious/noExplicitAny: test fixture
    } as any),
  );
  env.set(HomeAssistantConfig, {
    unitSystem: { temperature: "°C" },
    // biome-ignore lint/suspicious/noExplicitAny: test stub
  } as any);
}

afterEach(async () => {
  await server?.close().catch(() => {});
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function colorLight(
  entityId: string,
  on: boolean,
): HomeAssistantEntityInformation {
  const s = {
    entity_id: entityId,
    state: on ? "on" : "off",
    attributes: {
      friendly_name: "Bedroom Light",
      supported_color_modes: [
        LightDeviceColorMode.COLOR_TEMP,
        LightDeviceColorMode.HS,
      ],
      color_mode: on ? LightDeviceColorMode.HS : null,
      brightness: on ? 255 : null,
      hs_color: on ? [30, 50] : null,
      min_color_temp_kelvin: 2500,
      max_color_temp_kelvin: 6500,
    },
    context: { id: "ctx" },
    last_changed: "2026-01-01T00:00:00",
    last_updated: "2026-01-01T00:00:00",
  };
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  return { entity_id: entityId, state: s as any };
}

async function mount(entity: HomeAssistantEntityInformation) {
  server = await ServerNode.create({
    // biome-ignore lint/suspicious/noExplicitAny: env valid at runtime
    environment: env as any,
    id: `alexa-color-node-${counter++}`,
    network: { port: 0 },
    commissioning: { passcode: 20202021, discriminator: 3840 },
    basicInformation: { vendorId: VendorId(0xfff1), productId: 0x8000 },
  });
  const fabricManager = server.env.get(FabricManager);
  fabricManager.maybeFor = (() =>
    currentVendorId != null
      ? { rootVendorId: currentVendorId }
      : undefined) as never;
  const aggregator = new AggregatorEndpoint("aggregator");
  await server.add(aggregator);
  const endpoint = new Endpoint(LightDevice({ entity } as never), {
    id: "light",
  });
  await aggregator.add(endpoint);
  return endpoint;
}

const executeIfOffFalse = {
  optionsMask: { executeIfOff: false },
  optionsOverride: { executeIfOff: false },
};

async function actAsFabric(
  endpoint: Endpoint,
  vendorId: number | undefined,
  // biome-ignore lint/suspicious/noExplicitAny: drive the controller command
  fn: (agent: any) => Promise<void>,
) {
  currentVendorId = vendorId;
  await endpoint.act(async (agent) => {
    if (vendorId != null) {
      const ctx = Object.create(agent.context, {
        fabric: { value: 1 as FabricIndex, enumerable: true },
      });
      await fn(endpoint.agentFor(ctx));
    } else {
      await fn(agent);
    }
  });
}

describe("alexaTurnOnOnColor", () => {
  beforeEach(() => setupEnv(true));

  it("turns an off light on with hs_color when Alexa sends moveToHueAndSaturation", async () => {
    const endpoint = await mount(colorLight(`light.ac_${counter}`, false));
    calls.length = 0;

    await actAsFabric(endpoint, 4631, async (agent) => {
      await agent.colorControl.moveToHueAndSaturation({
        hue: 245,
        saturation: 210,
        transitionTime: 0,
        ...executeIfOffFalse,
      });
    });

    expect(endpoint.stateOf(OnOffServer).onOff).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toBe("light.turn_on");
    expect(calls[0].data).toMatchObject({ hs_color: expect.any(Array) });
  });

  it("turns an off light on with color_temp_kelvin when Alexa sends moveToColorTemperature", async () => {
    const endpoint = await mount(colorLight(`light.ac_${counter}`, false));
    calls.length = 0;

    await actAsFabric(endpoint, 4631, async (agent) => {
      await agent.colorControl.moveToColorTemperature({
        colorTemperatureMireds: 333,
        transitionTime: 0,
        ...executeIfOffFalse,
      });
    });

    expect(endpoint.stateOf(OnOffServer).onOff).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toBe("light.turn_on");
    expect(
      (calls[0].data as { color_temp_kelvin?: number }).color_temp_kelvin,
    ).toBeCloseTo(3003, 0);
  });

  it("turns an off light on with hs_color when Alexa sends moveToColor (XY)", async () => {
    const endpoint = await mount(colorLight(`light.ac_${counter}`, false));
    calls.length = 0;

    await actAsFabric(endpoint, 4631, async (agent) => {
      await agent.colorControl.moveToColor({
        colorX: 40000,
        colorY: 20000,
        transitionTime: 0,
        ...executeIfOffFalse,
      });
    });

    expect(endpoint.stateOf(OnOffServer).onOff).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toBe("light.turn_on");
    expect(calls[0].data).toMatchObject({ hs_color: expect.any(Array) });
  });

  it("still stages color without turning on for non-Alexa fabrics", async () => {
    const endpoint = await mount(colorLight(`light.ac_${counter}`, false));
    calls.length = 0;

    await actAsFabric(endpoint, 4937, async (agent) => {
      await agent.colorControl.moveToHueAndSaturation({
        hue: 100,
        saturation: 200,
        transitionTime: 0,
        ...executeIfOffFalse,
      });
    });

    expect(endpoint.stateOf(OnOffServer).onOff).toBe(false);
    expect(calls).toEqual([]);
  });

  it("stages color when the feature flag is disabled", async () => {
    await server?.close().catch(() => {});
    server = undefined;
    rmSync(dir, { recursive: true, force: true });
    setupEnv(false);

    const endpoint = await mount(colorLight(`light.ac_${counter}`, false));
    calls.length = 0;

    await actAsFabric(endpoint, 4631, async (agent) => {
      await agent.colorControl.moveToHueAndSaturation({
        hue: 245,
        saturation: 210,
        transitionTime: 0,
        ...executeIfOffFalse,
      });
    });

    expect(endpoint.stateOf(OnOffServer).onOff).toBe(false);
    expect(calls).toEqual([]);
  });
});
