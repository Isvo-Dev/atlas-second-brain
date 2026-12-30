// What the form of the Following page starts with. No "@/" imports here, so node can test it directly.

/** The typed address stays when a person leaves the page before following. Without storage it is just not kept. */
export function readDraft(key) {
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function keepDraft(key, address) {
  try {
    if (address) sessionStorage.setItem(key, address);
    else sessionStorage.removeItem(key);
  } catch {
    // The page works without it.
  }
}

/**
 * Where new pieces go: a workspace of this person, or the name of a new one when there is none yet.
 * @returns {{chosen: object|undefined, mayName: boolean}}
 */
export function placeFor(workspaces, wanted, mayCreate) {
  const chosen =
    workspaces.find(({ slug }) => slug === wanted) ?? workspaces[0];
  return { chosen, mayName: !chosen && mayCreate };
}
