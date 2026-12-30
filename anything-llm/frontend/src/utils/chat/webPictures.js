import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/**
 * Atlas gets the picture, not the browser, so the website learns nothing from
 * this browser and the page policy can stay closed.
 */
async function loadPicture(address) {
  const response = await fetch(`${API_BASE}/atlas/web-picture`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...baseHeaders() },
    body: JSON.stringify({ address }),
  });
  if (response.ok) return response.blob();
  const { error } = await response.json().catch(() => ({}));
  throw new Error(error || "The picture could not be loaded.");
}

async function onClick(event) {
  const button = event.target.closest?.("[data-atlas-load]");
  const box = button?.closest("[data-atlas-picture]");
  if (!box || button.disabled) return;
  button.disabled = true;
  button.textContent = "Loading";
  try {
    const picture = document.createElement("img");
    picture.src = URL.createObjectURL(
      await loadPicture(box.dataset.atlasPicture)
    );
    picture.alt = "Picture from another website";
    picture.className = "w-full h-auto";
    box.replaceWith(picture);
  } catch (error) {
    button.disabled = false;
    button.textContent = "Load this picture";
    box.querySelector("[role=alert]")?.remove();
    const message = document.createElement("span");
    message.setAttribute("role", "alert");
    message.textContent = error.message;
    box.append(message);
  }
}

let listening = false;
/** One listener for all boxes, because answers are shown as plain HTML. */
export function listenForPictureClicks() {
  if (listening) return;
  listening = true;
  document.addEventListener("click", onClick);
}
