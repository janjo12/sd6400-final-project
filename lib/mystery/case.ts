export const MAX_CASE_BYTES = 256 * 1024;

export type Mystery = {
  title: string;
  briefing: string;
  atmosphere: string;
  story: string;
  solution?: { answers: string[]; explanation: string };
};

export function openingBriefing(story: string) {
  const paragraphs = story.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const opening = paragraphs.slice(0, 2).join("\n\n");
  if (opening.length <= 700) return opening;
  const excerpt = opening.slice(0, 700);
  const sentenceEnd = Math.max(excerpt.lastIndexOf(". "), excerpt.lastIndexOf("! "), excerpt.lastIndexOf("? "));
  return excerpt.slice(0, sentenceEnd > 250 ? sentenceEnd + 1 : 700).trimEnd();
}

export function openingAtmosphere(story: string) {
  const paragraphs = story.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  return paragraphs.slice(0, 2).join("\n\n").slice(0, 420);
}

export function mysteryBriefing(story: string) {
  const sentences = story.match(/[^.!?]+[.!?]+(?:["’”)]*)|[^.!?]+$/gu) ?? [story];
  const details = sentences.map((sentence) => sentence.trim()).filter((sentence) =>
    /\b(murder|kill(?:ed|ing)?|dead|death|vanish(?:ed)?|missing|stol(?:e|en)|disappear(?:ed)?|robber(?:y|ed)|sabotag\w*|blackmail\w*|poison\w*|victim|suspect|mystery|case)\b/i.test(sentence),
  );
  return details.length ? details.slice(0, 3).join(" ") : openingBriefing(story);
}

export function parseMysteryText(input: string, filename?: string): Mystery {
  if (input.includes("\u0000")) throw new Error("Upload a valid UTF-8 text file.");
  const lines = input.replace(/\r\n?/g, "\n").trim().split("\n");
  const heading = lines[0].match(/^# +(.+)$/)?.[1].trim();
  if (heading) lines.shift();
  const title = heading || filename?.replace(/\.txt$/i, "").trim() || "Untitled mystery";
  const solutionLine = lines.findIndex((line) => /^## +Solution[ \t]*$/i.test(line));
  let solution: Mystery["solution"];
  if (solutionLine !== -1) {
    const answerText = lines.splice(solutionLine).slice(1).join("\n").trim();
    const [aliases, ...explanationLines] = answerText.split("\n");
    const answers = aliases.split("|").map((answer) => answer.trim()).filter(Boolean);
    const explanation = explanationLines.join("\n").trim();
    if (!answers.length || answers.length > 20 || answers.some((answer) => answer.length > 120) || !explanation || explanation.length > 2000) {
      throw new Error("After ## Solution, add one line of accepted answers and an explanation.");
    }
    solution = { answers, explanation };
  }

  const story = lines.join("\n").trim();
  if (!story) throw new Error("The text file must contain a mystery story.");
  return {
    title: title.slice(0, 120),
    briefing: mysteryBriefing(story),
    atmosphere: openingAtmosphere(story),
    story,
    solution,
  };
}

export type Source = { id: string; title: string; kind: string; text: string };
export type Turn = {
  action: string;
  reply: string;
  sources: Source[];
  steps: { tool: string; input: unknown; output: unknown }[];
};
export type InvestigationLead = {
  id: string;
  label: string;
  tool: "search_case" | "review_notebook";
  input: string;
};
export type PendingInvestigation = {
  id: string;
  route: "search" | "review";
  options: InvestigationLead[];
};
export type InvestigationNote = { id: string; title: string; detail: string };
export type CaseView = {
  id: string;
  title: string;
  briefing: string;
  atmosphere: string;
  hintsUsed: number;
  pendingInvestigation: PendingInvestigation | null;
  canAccuse: boolean;
  solved: boolean;
  turns: Pick<Turn, "action" | "reply">[];
  notebook: InvestigationNote[];
};

export function caseSources({ story }: Mystery): Source[] {
  const paragraphs = story.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  const passages: string[] = [];
  let current = "";

  for (const paragraph of paragraphs) {
    if (paragraph.length > 1100) {
      if (current) {
        passages.push(current);
        current = "";
      }
      for (let start = 0; start < paragraph.length;) {
        let end = Math.min(start + 1100, paragraph.length);
        if (end < paragraph.length) {
          const boundary = paragraph.lastIndexOf(" ", end);
          if (boundary > start + 700) end = boundary;
        }
        passages.push(paragraph.slice(start, end).trim());
        if (end === paragraph.length) break;
        start = end - 120;
      }
      continue;
    }

    if (current && current.length + paragraph.length + 2 > 1100) {
      passages.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }

  if (current) passages.push(current);
  return passages.map((text, index) => ({
    id: `E1.${index + 1}`,
    title: `Story passage ${index + 1}`,
    kind: "scene",
    text,
  }));
}
