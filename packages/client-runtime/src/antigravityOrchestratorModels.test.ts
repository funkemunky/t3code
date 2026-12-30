import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { antigravityOrchestratorPlannerName } from "./antigravityOrchestratorModels.ts";

it("recognizes Antigravity's catalog-built choices and native presets as planner models", () => {
  const antigravity = ProviderDriverKind.make("antigravity");
  const opencode = ProviderDriverKind.make("opencode");
  const models = [
    { slug: "t3-orchestrator-gemini-4-argon", name: "Orchestrator · Gemini Argon" },
    { slug: "gemini-pro-orchestrator", name: "Orchestrator" },
    { slug: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
    { slug: "gemini-4-argon", name: "Gemini Argon" },
  ];

  expect(models.map((model) => antigravityOrchestratorPlannerName(antigravity, model))).toEqual([
    "Gemini Argon",
    "Gemini Carbon",
    "Gemini Neon",
    undefined,
  ]);
  expect(models.map((model) => antigravityOrchestratorPlannerName(opencode, model))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
