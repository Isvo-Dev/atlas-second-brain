// A web page or drawing from an answer, made so that it contacts no other computer when it is shown or opened.
const POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'";

/** The page without what a policy cannot stop: links that connect early, and moving to another address. */
export function ownPage(html) {
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const part of page.querySelectorAll("link, base, meta[http-equiv]"))
    part.remove();
  const policy = page.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", POLICY);
  page.head.prepend(policy);
  return `<!DOCTYPE html>${page.documentElement.outerHTML}`;
}

export const hasProgram = (html) =>
  /<script|\son[a-z]+\s*=|javascript:/i.test(html);

const SVG = "http://www.w3.org/2000/svg";
const ACTIVE = /^(script|handler|listener|foreignObject|set|animate.*)$/i;
// Of what a style can load, only a part of the same drawing.
const LOADS = /\\|@|image\(|image-set\(|src\(|url\((?!\s*["']?#)/i;

/** True when each part of the drawing is known to load nothing and to do nothing. */
function onlyDraws(svg) {
  const file = new DOMParser().parseFromString(svg, "image/svg+xml");
  // Anything before the drawing can name a style sheet or hide text.
  if ([...file.childNodes].some((node) => ![1, 3, 8].includes(node.nodeType)))
    return false;
  return [...file.querySelectorAll("*")].every(
    (part) =>
      part.namespaceURI === SVG &&
      !ACTIVE.test(part.localName) &&
      !(part.localName === "style" && LOADS.test(part.textContent)) &&
      [...part.attributes].every(({ localName, value }) => {
        if (/^(on|base$)/i.test(localName)) return false;
        if (/^(href|src)$/i.test(localName))
          return /^(#|data:image\/)/i.test(value);
        return !LOADS.test(value);
      })
  );
}

/** A drawing for a file. One that only draws stays exactly as it was written. */
export function ownDrawing(svg, clean) {
  return onlyDraws(svg) ? svg : clean(svg);
}
