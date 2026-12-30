import { Image } from "@phosphor-icons/react";
import "./pictures.css";

/** The chosen model reads only text, and another one on this computer reads pictures. */
export function PictureOffer({ reason, model, onRead }) {
  return (
    <div
      className="atlas-notice atlas-picture-offer"
      role="alert"
      data-testid="atlas-picture-offer"
    >
      <p>{reason}</p>
      {onRead && (
        <>
          <button
            type="button"
            className="atlas-btn atlas-btn-primary"
            onClick={() => onRead(model)}
            data-testid="atlas-picture-read"
          >
            <Image size={16} aria-hidden="true" />
            Read the picture with {model}
          </button>
          <p className="atlas-help">
            Only for this question. The picture stays on this computer.
          </p>
        </>
      )}
    </div>
  );
}

/** Under an answer to which a picture went along. */
export function FromPicture({ label }) {
  return (
    <p
      className="atlas-help atlas-from-picture"
      data-testid="atlas-from-picture"
    >
      <Image size={16} aria-hidden="true" />
      {label}
    </p>
  );
}
