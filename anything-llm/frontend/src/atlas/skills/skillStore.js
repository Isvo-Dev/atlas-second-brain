import { useSyncExternalStore } from "react";
import System from "@/models/system";
import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";
import { commandFor, fromPreset, mergeSkills, toPrompt } from "./skills.mjs";

// One list for the whole page, so a new skill shows up everywhere at once.
let state = { skills: [], loading: true, error: null };
let latestLoad = 0;
const listeners = new Set();

async function readySkills() {
  const response = await fetch(`${API_BASE}/atlas/skills`, {
    headers: baseHeaders(),
  });
  if (!response.ok) throw new Error(`Skills: HTTP ${response.status}`);
  return (await response.json()).skills;
}

export async function reload() {
  const load = ++latestLoad;
  let error = null;
  const [ready, presets] = await Promise.all([
    readySkills().catch((e) => {
      console.error(e);
      error = "The ready-made skills could not be loaded.";
      return [];
    }),
    System.getSlashCommandPresets(),
  ]);
  if (load !== latestLoad) return;
  state = {
    skills: mergeSkills(ready, presets.map(fromPreset)),
    loading: false,
    error,
  };
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  if (listeners.size === 0) reload();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every skill: `{ skills, loading, error, reload }`. */
export default function useSkills() {
  return { ...useSyncExternalStore(subscribe, () => state), reload };
}

/**
 * Creates an own skill, or changes `skill` when one is given. A changed skill
 * keeps its command, so messages and habits built on it still work.
 * @returns {Promise<number>} the id of the saved skill
 */
export async function saveSkill(skill, { name, instruction, steps }) {
  const prompt = toPrompt(instruction, steps);
  const data = { prompt, description: name.trim() };
  let result;
  if (skill) {
    data.command = skill.command;
    result = await System.updateSlashCommandPreset(skill.id, data);
  } else {
    const saved = await System.getSlashCommandPresets();
    const taken = [...saved, ...state.skills].map(({ command }) => command);
    data.command = commandFor(name, taken);
    result = await System.createSlashCommandPreset(data);
  }
  // The server answers with the older skill when the command was just taken.
  if (result.preset?.prompt !== prompt)
    throw new Error(result.error || "The command is already in use.");
  await reload();
  return result.preset.id;
}

export async function deleteSkill(skill) {
  if (!(await System.deleteSlashCommandPreset(skill.id)))
    throw new Error("The skill could not be deleted.");
  await reload();
}
