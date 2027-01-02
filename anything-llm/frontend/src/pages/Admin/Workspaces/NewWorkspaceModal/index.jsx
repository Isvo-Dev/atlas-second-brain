import React, { useState } from "react";
import Admin from "@/models/admin";
import Workspace from "@/models/workspace";
import useUser from "@/hooks/useUser";
import { useTranslation } from "react-i18next";
import {
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalPrimaryButton,
  ModalSecondaryButton,
  ModalInput,
} from "@/components/lib/Modal";

export default function NewWorkspaceModal({ closeModal }) {
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const { t } = useTranslation();
  const { user } = useUser();
  const handleCreate = async (e) => {
    setError(null);
    e.preventDefault();
    const form = new FormData(e.target);
    const name = form.get("name");
    const { workspace, error, message } = user
      ? await Admin.newWorkspace(name)
      : await Workspace.new({ name });
    if (!workspace) setError(error ?? message);
    else if (error ?? message) setNotice(error ?? message);
    else window.location.reload();
  };

  if (notice)
    return (
      <div className="flex flex-col gap-y-5">
        <ModalHeader
          title="Workspace created"
          onClose={() => window.location.reload()}
        />
        <ModalBody>
          <p className="text-zinc-400 light:text-slate-600 text-sm">{notice}</p>
        </ModalBody>
        <ModalFooter>
          <ModalPrimaryButton
            type="button"
            onClick={() => window.location.reload()}
          >
            OK
          </ModalPrimaryButton>
        </ModalFooter>
      </div>
    );

  return (
    <form onSubmit={handleCreate} className="flex flex-col gap-y-5">
      <ModalHeader title="Create new workspace" onClose={closeModal} />
      <ModalBody>
        <ModalInput
          label={t("common.workspaces-name")}
          name="name"
          type="text"
          placeholder="My workspace"
          minLength={4}
          required={true}
          autoComplete="off"
        />
        {error && <p className="text-red-400 text-sm">Error: {error}</p>}
        {user && (
          <p className="text-zinc-400 light:text-slate-600 text-xs md:text-sm">
            After creating this workspace only admins will be able to see it.
            You can add users after it has been created.
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <ModalSecondaryButton onClick={closeModal} type="button">
          Cancel
        </ModalSecondaryButton>
        <ModalPrimaryButton type="submit">Create workspace</ModalPrimaryButton>
      </ModalFooter>
    </form>
  );
}
