import { describe, expect, it } from "vitest";
import { connectCommands } from "./parallax";

describe("connectCommands", () => {
  it("passes the key, name and this dashboard to the scripts", () => {
    const { linux, windows } = connectCommands("rsa_abc'def", "Team's PC", "https://auth.chatfieldrobotics.org/");
    expect(linux).toContain("curl -fsSL https://scout.chatfieldrobotics.org/connect-gpu.sh |");
    expect(linux).toContain(`RESONANCE_AGENT_KEY='rsa_abc'\\''def'`);
    expect(linux).toContain("RESONANCE_SITE='https://scout.chatfieldrobotics.org'");
    expect(linux).toContain(`bash -s -- --name 'Team'\\''s PC'`);
    expect(linux).not.toContain("RESONANCE_AUTH_URL");
    expect(windows).toContain("$env:RESONANCE_AGENT_KEY='rsa_abc''def'");
    expect(windows).toContain("$env:RESONANCE_AGENT_NAME='Team''s PC'");
    expect(windows).toContain("irm https://scout.chatfieldrobotics.org/connect-gpu.ps1 | iex");
  });

  it("names a sign-in service other than the default", () => {
    const { linux, windows } = connectCommands("rsa_x", "PC", "https://auth.example.org");
    expect(linux).toContain("RESONANCE_AUTH_URL='https://auth.example.org'");
    expect(windows).toContain("$env:RESONANCE_AUTH_URL='https://auth.example.org'");
  });
});
