import React from "react";

/** The files that could not be added or read, and those with pages missing. */
export default function UploadProblems({ workspaceName, failed, partly }) {
  const groups = [
    [`These files did not work in ${workspaceName}:`, failed],
    [
      `These files were added to ${workspaceName}, but not every page could be read:`,
      partly,
    ],
  ].filter(([, files]) => files.length > 0);
  return (
    <div>
      {groups.map(([heading, files]) => (
        <React.Fragment key={heading}>
          {heading}
          <ul>
            {files.map((file, index) => (
              <li key={index}>
                <strong>{file.name}</strong> ({file.reason})
              </li>
            ))}
          </ul>
        </React.Fragment>
      ))}
    </div>
  );
}
