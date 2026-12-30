/**
 * Ready-made skills: ways of working that come with Atlas. A user's own skills
 * are their saved slash commands (SlashCommandPresets).
 *
 * The question the user typed follows straight after `prompt`, so each prompt
 * ends where that text fits. A prompt never holds a slash command. Keep prompts
 * short: they are also the text used to search the sources.
 */
const READY_SKILLS = [
  {
    id: "research-my-sources",
    name: "Research my sources",
    about: "Answers a question from your sources and shows where it found it.",
    command: "/research-my-sources",
    prompt: `Answer my question from my sources.
- Start with the answer in one or two sentences, then give the main points.
- Use only what the sources say, and name the source after each point.
- Say where sources disagree.
- End with what the sources do not cover. If they hold no answer, say so and do not guess.
If my question is unclear, ask me one short question first.

My question:`,
    steps: false,
    own: false,
  },
  {
    id: "summarise-a-source",
    name: "Summarise a source",
    about: "Gives the main points of one source in a few lines.",
    command: "/summarise-a-source",
    prompt: `Summarise one of my sources.
- Name the source, then say in one or two sentences what it is about.
- List its main points, at most seven, in its own order, and say where in the source each one is when you can see that.
- Use only what the source says. Say so if you can see only part of it.
If I name no source and there are several, ask me which one.

The source, and what I want to know about it:`,
    steps: false,
    own: false,
    questionOptional: true,
  },
  {
    id: "compare-sources",
    name: "Compare sources",
    about: "Shows where your sources agree, differ or say nothing.",
    command: "/compare-sources",
    prompt: `Compare my sources on the subject below.
- Start with the most important difference in one sentence.
- Then make a table with one row for each point and one column for each source.
- Below it, say where they agree and where they contradict each other, and name the source each time.
- Use only what the sources say. Write "not mentioned" where a source says nothing.
If it is unclear what to compare, ask me one short question first.

What to compare:`,
    steps: false,
    own: false,
  },
  {
    id: "find-patterns",
    name: "Find patterns",
    about: "Counts and compares what comes up across all your sources.",
    command: null,
    prompt: null,
    steps: false,
    own: false,
    opens: "analyst",
  },
  {
    id: "improve-my-text",
    name: "Improve my text",
    about: "Makes your text clearer and keeps your meaning and your voice.",
    command: "/improve-my-text",
    prompt: `Improve the text below.
- Keep its meaning, its language and my way of writing. Add no facts.
- Fix mistakes, cut what is not needed and make long sentences shorter.
- Give the improved text first, ready to copy. Then list the most important changes in at most three lines.
- Point out anything that is unclear or that needs a source.
If there is no text, ask me for it.

My text:`,
    steps: false,
    own: false,
  },
  {
    id: "plan-from-an-idea",
    name: "Plan from an idea",
    about: "Turns an idea into a goal and clear first steps.",
    command: "/plan-from-an-idea",
    prompt: `Turn my idea into a plan I can start on.
- State the goal in one sentence, and how I will know that it worked.
- Give the steps in order, at most eight. Start each one with a verb and say what it delivers.
- Use my sources where they help, and name the source each time.
- End with the biggest risk, what is still missing, and the one thing to do first. Mark your own assumptions.
If the idea is too vague to plan, ask me one short question first.

My idea:`,
    steps: false,
    own: false,
  },
];

/**
 * The skill a message starts with and the words the person wrote after it.
 * The chat window does the same with fromMessage in
 * frontend/src/atlas/skills/skills.mjs.
 * @param {string} text
 * @param {{command: string, prompt: string, description: string}[]} presets - the user's own commands
 * @returns {{name: string, words: string}|null} null when it starts with no skill
 */
function splitSkill(text, presets = []) {
  const own = presets.map((preset) => ({
    ...preset,
    name: preset.description?.trim() || preset.command.slice(1),
  }));
  const ready = READY_SKILLS.filter(
    ({ command }) => command && !own.some((skill) => skill.command === command)
  );
  for (const { name, command, prompt } of [...own, ...ready]) {
    const instruction = String(prompt || "")
      .trim()
      .replace(/^@agent\s+/, "");
    for (const start of [command, prompt?.trim(), instruction]) {
      if (!start || !text.startsWith(start)) continue;
      const rest = text.slice(start.length);
      if (rest && !/^\s/.test(rest)) continue;
      return { name, words: rest.trim() };
    }
  }
  return null;
}

/**
 * A sent message as a person reads it: "Compare sources: the two pumps" and not
 * the command or the long instruction.
 */
function readableMessage(text, presets = []) {
  const skill = splitSkill(text, presets);
  if (!skill) return text;
  return skill.words ? `${skill.name}: ${skill.words}` : skill.name;
}

/**
 * What to look for in the sources: the person's own words. The instruction of a
 * skill is for the model; in a search it hides the question, and "Only my
 * sources" then finds nothing. A skill sent alone searches with its instruction.
 */
function searchWords(text, expanded, presets = []) {
  return splitSkill(text, presets)?.words || expanded;
}

module.exports = { READY_SKILLS, readableMessage, searchWords };
