import { SavedIndicator } from "@/components/AutosaveForm";

/**
 * One setting inside an AutosaveForm: its name, a line of help and its control.
 * @param {string} props.id - id of the control; the help line gets `${id}-help`
 * @param {string} [props.name] - form field that shows "Saved" beside the label
 * @param {boolean} [props.group] - true when the control is more than one element
 */
export default function Field({ id, name, label, help, group, children }) {
  const Label = group ? "div" : "label";
  return (
    <div
      className="atlas-ws-field"
      role={group ? "group" : undefined}
      aria-labelledby={group ? `${id}-label` : undefined}
      aria-describedby={group && help ? `${id}-help` : undefined}
    >
      <Label
        id={`${id}-label`}
        htmlFor={group ? undefined : id}
        className="atlas-ws-label"
      >
        {label}
        {name && <SavedIndicator name={name} />}
      </Label>
      {help && (
        <p id={`${id}-help`} className="atlas-help">
          {help}
        </p>
      )}
      {children}
    </div>
  );
}
