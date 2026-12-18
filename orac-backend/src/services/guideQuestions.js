// Extra "this is a procedural question" phrasings for the ORAC Guide (lane 03).
// Narrow on purpose so answers already proved for Sales, Management and Finance
// are not widened. Input text is already normalised (NFKC, lower case).
export const GUIDE_PROCEDURAL_PATTERN = new RegExp([
  "\\bwhich job am i on\\b",
  "\\bready (?:to be )?assigned\\b",
  "\\b(?:on|in) the (?:vehicle )?regist(?:er|ry)\\b",
  "\\bi need to (?:buy|take stock|record|report)\\b",
  "\\bgoods (?:have )?arrived\\b",
  "\\b(?:vehicle|truck|bakkie) is going out\\b"
].join("|"));
