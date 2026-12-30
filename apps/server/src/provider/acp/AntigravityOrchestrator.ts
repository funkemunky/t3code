import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { AntigravitySettings } from "@t3tools/contracts/settings";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Acp from "effect-acp/compat";
import { AcpTransportError, type AcpError } from "effect-acp/errors";

const planners = new Map([
  ["gemini-pro-orchestrator-neon", "gemini-4-neon"],
  ["gemini-pro-orchestrator", "gemini-4-carbon"],
  ["gemini-pro-orchestrator-argon", "gemini-4-argon"],
  ["t3-orchestrator-claude-opus-5-5", "claude-opus-5-5"],
]);

export function withOrchestratorPlanners(models: ReadonlyArray<ServerProviderModel>) {
  if (!models.some((model) => model.slug.startsWith("gemini-pro-orchestrator"))) return models;
  const result = [...models];
  for (const [slug, family] of planners) {
    const planner = models.find((model) => model.slug === family);
    if (!planner) continue;
    const index = models.findIndex((model) => model.slug === slug);
    const preset = models[index];
    if (!preset && !slug.startsWith("t3-orchestrator-")) continue;
    const model = {
      ...(preset ?? { slug, isCustom: false }),
      name: `Orchestrator · ${planner.name}`,
      capabilities: planner.capabilities,
    };
    if (preset) result[index] = model;
    else result.push(model);
  }
  return result;
}

export function orchestratorSelection(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel>,
  settings: Pick<AntigravitySettings, "executorModel" | "executorThinkingLevel">,
) {
  const family = planners.get(selection.model);
  if (!family) return;
  const level = selection.options?.find(
    (option) => option.id === "thought_level" || option.id === "thinking_level",
  )?.value;
  const preset = selection.model.startsWith("t3-orchestrator-")
    ? models.find((model) => model.slug.startsWith("gemini-pro-orchestrator"))?.slug
    : selection.model;
  if (
    preset === selection.model &&
    !level &&
    !settings.executorModel &&
    !settings.executorThinkingLevel
  )
    return;
  const executor =
    settings.executorModel ||
    ["gemini-helium", "gemini-4-hydrogen"].find((slug) =>
      models.some((model) => model.slug === slug),
    );
  const role = (slug: string, selected: unknown) => {
    const model = models.find((entry) => entry.slug === slug);
    const effort = model?.capabilities?.optionDescriptors?.find(
      (option) => option.role === "reasoning",
    );
    if (!model || effort?.type !== "select") return;
    const value =
      selected ||
      effort.currentValue ||
      (effort.options.some((option) => option.id === "high") ? "high" : effort.options.at(-1)?.id);
    if (!effort.options.some((option) => option.id === value)) return;
    return `${slug}-${value}`;
  };
  return {
    preset,
    planner: role(family, level),
    executor: executor && role(executor, settings.executorThinkingLevel),
  };
}

const isTransportError = Schema.is(AcpTransportError);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.String,
      step_update: Schema.optional(
        Schema.Struct({
          step_type: Schema.String,
          text_delta: Schema.optional(Schema.String),
        }),
      ),
      result: Schema.optional(
        Schema.Struct({
          status: Schema.String,
          conversation_id: Schema.String,
          response: Schema.optional(Schema.String),
          error: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
);

export interface NativeTurn {
  readonly sessionId: string;
  readonly preset: string;
  readonly planner: string;
  readonly executor: string;
  readonly mode: RuntimeMode | "plan";
  readonly extraRoots: ReadonlyArray<string>;
  readonly prompt: Acp.PromptRequest["prompt"];
  readonly update: (event: Acp.SessionNotification) => Effect.Effect<void, AcpError>;
}

export const runOrchestrator = Effect.fn("Antigravity.runOrchestrator")(
  function* (
    turn: NativeTurn,
    launch: {
      readonly executable: string;
      readonly cwd: string;
      readonly profile: string;
      readonly env: NodeJS.ProcessEnv;
    },
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fail = (detail: string) => new AcpTransportError({ detail, cause: undefined });
    if (turn.prompt.some((block) => block.type !== "text")) {
      return yield* fail("Antigravity’s custom Orchestrator accepts text prompts only.");
    }
    const content = turn.prompt
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
    // Standalone agy ignores GEMINI_HOME for its login. Give this turn a private
    // home pointing at the instance's ACP account and native conversation store.
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-turn-" });
    const gemini = path.join(home, ".gemini");
    yield* fs.makeDirectory(gemini, { mode: 0o700 });
    yield* fs.symlink(
      path.join(launch.profile, "antigravity-acp"),
      path.join(gemini, "antigravity-cli"),
    );
    const env = {
      ...launch.env,
      HOME: home,
      USERPROFILE: home,
      GEMINI_HOME: gemini,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    };
    const args = [
      "--no-server",
      "--conversation",
      turn.sessionId,
      "--model",
      turn.preset,
      "--settings",
      encode({ agentMode: "", orchestrator: { planner: turn.planner, executor: turn.executor } }),
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--print=",
    ];
    for (const root of turn.extraRoots) args.push("--add-dir", root);
    if (turn.mode === "full-access") args.push("--dangerously-skip-permissions");
    else if (turn.mode === "auto-accept-edits") args.push("--mode", "accept-edits");
    else if (turn.mode !== "approval-required") args.push("--mode", turn.mode);
    const resolved = yield* resolveSpawnCommand(launch.executable, args, { env });
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        env,
        cwd: launch.cwd,
        extendEnv: false,
        shell: resolved.shell,
        stdin: Stream.make(
          new TextEncoder().encode(encode({ event: "user", message: { content } }) + "\n"),
        ),
      }),
    );
    yield* Stream.runDrain(child.stderr).pipe(Effect.forkChild);
    let completed = false;
    let streamed = false;
    const emit = (text: string) =>
      turn.update({
        sessionId: turn.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      });
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(
        Effect.fnUntraced(function* (line) {
          if (!line.trim()) return;
          const event = yield* decodeEvent(line).pipe(
            Effect.mapError(() => fail("Invalid Antigravity CLI response.")),
          );
          const step = event.step_update;
          if (step?.step_type === "agent_response" && step.text_delta) {
            streamed = true;
            yield* emit(step.text_delta);
          }
          if (event.event === "result" && event.result) {
            const result = event.result;
            if (result.status !== "SUCCESS" || result.conversation_id !== turn.sessionId) {
              return yield* fail(
                result.error || "Antigravity could not complete the Orchestrator turn.",
              );
            }
            if (!streamed && !result.response?.trim()) {
              return yield* fail(
                "Antigravity returned no reply. Headless Orchestrator turns cannot ask for interactive approval.",
              );
            }
            if (!streamed && result.response) yield* emit(result.response);
            completed = true;
          }
        }),
      ),
    );
    if (Number(yield* child.exitCode) !== 0 || !completed) {
      return yield* fail(
        "Antigravity Orchestrator exited before completing the turn. Check your agy version and sign-in.",
      );
    }
    return { stopReason: "end_turn" as const };
  },
  Effect.scoped,
  Effect.mapError((cause) =>
    isTransportError(cause)
      ? cause
      : new AcpTransportError({ detail: "Could not run the Antigravity Orchestrator.", cause }),
  ),
);
