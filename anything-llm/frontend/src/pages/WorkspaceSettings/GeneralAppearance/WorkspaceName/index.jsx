import Field from "../../Field";

export default function WorkspaceName({ workspace }) {
  return (
    <Field
      id="atlas-ws-name"
      name="name"
      label="Name"
      help="Only the name changes. Chats and sources stay as they are."
    >
      <input
        id="atlas-ws-name"
        name="name"
        type="text"
        minLength={2}
        maxLength={80}
        defaultValue={workspace.name}
        className="atlas-input atlas-ws-short"
        aria-describedby="atlas-ws-name-help"
        required={true}
        autoComplete="off"
      />
    </Field>
  );
}
