import createDOMPurify from "dompurify";
import { isOutside, isOwnAddress, isOwnCommand } from "../ownAddress.mjs";
import { listenForPictureClicks } from "./webPictures";

/**
 * The only cleaner for text that is shown as HTML. Besides scripts, it takes out
 * everything that would contact another computer when it is shown: the
 * address can carry text from the chat. A picture or video from elsewhere
 * becomes a box that says so. From Atlas itself, only pictures and files load,
 * because other addresses of Atlas are commands.
 */
const DOMPurify = createDOMPurify(window);
DOMPurify.setConfig({
  ADD_ATTR: ["target", "rel"],
  // A style sheet can load things and can change all of Atlas. A form could send
  // something to Atlas, also from a button that belongs to another form.
  FORBID_TAGS: ["style", "form"],
  FORBID_ATTR: ["action", "formaction", "form", "formmethod"],
});

const LOADS_AT_ONCE = ["src", "poster", "background", "href", "xlink:href"];
const ONLY_WORDS = ["alt", "title", "aria-label"];

/** True when a style value can load something that is not from Atlas. */
function stylesLoad(value) {
  // A backslash can hide any of these names, and no style here needs one.
  if (/\\|@import|image-set\(|\bimage\(|\bsrc\(/i.test(value)) return true;
  return [...value.matchAll(/url\(\s*["']?([^"')]*)/gi)].some(
    ([, address]) => !address.startsWith("#") && !isOwnAddress(address)
  );
}

const elsewhere = new WeakMap(); // element -> the address that was taken out
const ownBoxes = new WeakSet();

DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
  const { attrName: name, attrValue: value } = data;
  if (ownBoxes.has(node)) return;
  // Only the boxes below may carry these, or an answer could make its own.
  if (name.startsWith("data-atlas-") || name === "srcset")
    return void (data.keepAttr = false);
  if (ONLY_WORDS.includes(name)) return;
  const tag = node.nodeName.toLowerCase();
  if (name.endsWith("href") && ["a", "area"].includes(tag)) {
    if (isOwnCommand(value)) data.keepAttr = false;
    return; // the other links wait for a click
  }
  if (LOADS_AT_ONCE.includes(name)) {
    if (value.startsWith("#") || isOwnAddress(value)) return;
    data.keepAttr = false;
    if (name === "src") elsewhere.set(node, value);
    return;
  }
  if (stylesLoad(value)) data.keepAttr = false;
});

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  const address = elsewhere.get(node);
  const tag = node.nodeName.toLowerCase();
  if (!address || !["img", "video", "audio"].includes(tag)) return;
  node.replaceWith(boxFor(node.ownerDocument, tag, address));
});

function boxFor(document, tag, address) {
  const add = (parent, name, text, attributes = {}) => {
    const element = document.createElement(name);
    for (const [key, value] of Object.entries(attributes))
      element.setAttribute(key, value);
    element.textContent = text;
    ownBoxes.add(element);
    parent?.append(element);
    return element;
  };
  const picture = tag === "img";
  const outside = isOutside(address);
  const box = add(null, "span", "", { class: "atlas-web-picture" });
  const what = picture ? "Picture" : "Media";
  add(
    box,
    "span",
    outside
      ? `${what} from another website`
      : `${what} without a usable address`
  );
  add(box, "span", address, { class: "atlas-web-picture-address", dir: "ltr" });
  if (picture && outside) {
    box.setAttribute("data-atlas-picture", address);
    add(box, "button", "Load this picture", {
      type: "button",
      class: "atlas-btn",
      "data-atlas-load": "",
    });
  }
  return box;
}

listenForPictureClicks();

export default DOMPurify;
