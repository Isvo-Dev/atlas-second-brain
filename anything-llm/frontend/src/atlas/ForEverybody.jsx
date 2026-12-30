import React from "react";

/**
 * Settings that change what everybody sees. The server lets only an administrator
 * change them. `user` is empty when Atlas has one user without a password.
 */
export default function ForEverybody({ user, children }) {
  const mayChange = !user || user.role === "admin";
  return (
    <fieldset className="atlas-for-everybody" disabled={!mayChange}>
      {!mayChange && (
        <p className="atlas-help" role="note">
          These settings hold for everybody who uses this Atlas. Only an
          administrator can change them.
        </p>
      )}
      {children}
    </fieldset>
  );
}
