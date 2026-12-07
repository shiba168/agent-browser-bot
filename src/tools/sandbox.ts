import type { Sandbox } from "@vercel/sandbox";
import { config, sandboxEnabled, hasExplicitSandboxCreds } from "../config.js";

/**
 * The agent's own computer: an isolated Linux microVM on Vercel Sandbox.
 * Created lazily on the first shell command, destroyed when the task ends.
 * Billed on Active CPU, so time spent waiting for the model is ~free.
 */
export class AgentComputer {
  private sandbox?: Sandbox;

  get enabled() {
    return sandboxEnabled;
  }

  private async ensure(): Promise<Sandbox> {
    if (this.sandbox) return this.sandbox;
    // Loaded on first use only, so the bot still works if the sandbox SDK can't load.
    const { Sandbox } = await import("@vercel/sandbox");
    const base = { timeout: config.sandboxTimeoutMin * 60 * 1000, resources: { vcpus: 2 } };
    // On Vercel, no token needed: the SDK uses the deployment's OIDC identity.
    this.sandbox = hasExplicitSandboxCreds
      ? await Sandbox.create({
          ...base,
          token: config.vercelToken,
          teamId: config.vercelTeamId,
          projectId: config.vercelProjectId,
        })
      : await Sandbox.create(base);
    return this.sandbox;
  }

  async run(command: string): Promise<string> {
    if (!this.enabled) return "Sandbox is disabled (VERCEL_TOKEN/TEAM_ID/PROJECT_ID not set).";
    const sbx = await this.ensure();
    const result = await sbx.runCommand("bash", ["-lc", command]);
    const [out, err] = await Promise.all([result.stdout(), result.stderr()]);
    const clip = (s: string) => (s.length > 4000 ? s.slice(0, 2000) + "\n…[clipped]…\n" + s.slice(-2000) : s);
    return `exit=${result.exitCode}\n--- stdout ---\n${clip(out)}\n--- stderr ---\n${clip(err)}`;
  }

  async stop(): Promise<void> {
    if (!this.sandbox) return;
    try {
      await this.sandbox.stop();
    } catch {}
    this.sandbox = undefined;
  }
}
