import React from "react";
import { X } from "@phosphor-icons/react";
import "./skills.css";

/** The name of a skill. Without `onRemove` it is only a label. */
export default function SkillChip({ skill, onRemove }) {
  return (
    <span className="atlas-skill-chip" data-testid="atlas-skill-chip">
      <span className="atlas-skill-chip-name">{skill.name}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${skill.name}`}
          data-testid="atlas-skill-chip-remove"
        >
          <X size={14} />
        </button>
      )}
    </span>
  );
}
