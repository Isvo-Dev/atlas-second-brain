import { useEffect } from "react";
import useGetProviderModels, {
  DISABLED_PROVIDERS,
} from "@/hooks/useGetProvidersModels";
import { useAutosaveForm } from "@/components/AutosaveForm";
import Field from "../Field";

/**
 * The models of one provider as a form field.
 * @param {string} [props.value] - the saved model, only when it belongs to this provider
 * @param {(model: string) => boolean} [props.supports] - leaves out models that cannot be used here
 * @param {React.ReactNode} [props.withoutList] - shown for a provider that has no list of models
 */
export default function ModelSelect({
  name,
  help,
  provider,
  value,
  supports = () => true,
  withoutList = null,
}) {
  const { defaultModels, customModels, loading, downloadedModels } =
    useGetProviderModels(provider);
  const { save } = useAutosaveForm();

  // A provider change is only persisted once its model list is ready so both save together.
  useEffect(() => {
    if (!loading) save();
  }, [loading]);

  if (DISABLED_PROVIDERS.includes(provider)) return withoutList;

  const id = `atlas-ws-${name}`;
  if (loading)
    return (
      <Field id={id} name={name} label="Model" help={help}>
        <select key="loading" id={id} className="atlas-input" disabled>
          <option>Looking for models</option>
        </select>
      </Field>
    );

  // Some providers list their models by maker.
  const byMaker = Array.isArray(customModels)
    ? [["Other models", customModels]]
    : Object.entries(customModels);
  const groups = [
    ["Usual models", defaultModels.map((model) => ({ id: model }))],
    ["Already downloaded", downloadedModels],
    ...byMaker.map(([maker, models]) => [
      maker,
      models.filter((model) => !model.downloaded),
    ]),
  ]
    .map(([label, models]) => [label, models.filter((m) => supports(m.id))])
    .filter(([, models]) => models.length > 0);

  // Without its own line, a model that is not listed now (its server is off, for
  // example) would be replaced when another field is saved.
  const listed = groups.some(([, models]) =>
    models.some((m) => m.id === value)
  );
  if (value && !listed) groups.unshift(["In use now", [{ id: value }]]);

  return (
    <Field id={id} name={name} label="Model" help={help}>
      <select
        key={provider}
        id={id}
        name={name}
        defaultValue={value ?? undefined}
        required={true}
        className="atlas-input"
        aria-describedby={`${id}-help`}
      >
        {groups.map(([label, models]) => (
          <optgroup key={label} label={label}>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name || model.id}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </Field>
  );
}
