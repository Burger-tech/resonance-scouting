#!/usr/bin/env node
/**
 * Registers the Resonance bot's slash commands (/scout) with Discord.
 * Run once after creating the Discord application, and again whenever
 * src/discord-commands.json changes (CI does this on deploy when
 * DISCORD_BOT_TOKEN is set). Global commands can take a few minutes to show up.
 *
 *   DISCORD_APPLICATION_ID=… DISCORD_BOT_TOKEN=… node scripts/discord-commands.mjs
 */
import { readFile } from "node:fs/promises";

const app = process.env.DISCORD_APPLICATION_ID;
const token = process.env.DISCORD_BOT_TOKEN;
if (!app || !token) {
  console.error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN.");
  process.exit(1);
}
const commands = JSON.parse(await readFile(new URL("../src/discord-commands.json", import.meta.url), "utf8"));
const res = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(app)}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify(commands),
});
if (!res.ok) {
  console.error(`Discord answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
  process.exit(1);
}
console.log(`✓ Registered ${commands.map((c) => `/${c.name}`).join(", ")} with Discord`);
