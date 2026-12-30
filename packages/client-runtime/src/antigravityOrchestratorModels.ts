import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";

export const ANTIGRAVITY_ORCHESTRATOR_NAME = "Orchestrator";
const ORCHESTRATOR_MODEL_NAME_PREFIX = `${ANTIGRAVITY_ORCHESTRATOR_NAME} · `;

export function antigravityOrchestratorPlannerName(
  driverKind: ProviderDriverKind,
  model: { readonly slug: string; readonly name: string },
): string | undefined {
  if (driverKind !== "antigravity") return undefined;
  switch (model.slug) {
    case "gemini-pro-orchestrator-argon":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Gemini model name
      return "Gemini Argon";
    case "gemini-pro-orchestrator":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Gemini model name
      return "Gemini Carbon";
    case "gemini-pro-orchestrator-neon":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Gemini model name
      return "Gemini Neon";
  }
  if (!model.slug.startsWith("t3-orchestrator-")) return undefined;
  return model.name.startsWith(ORCHESTRATOR_MODEL_NAME_PREFIX)
    ? model.name.slice(ORCHESTRATOR_MODEL_NAME_PREFIX.length)
    : model.name;
}
