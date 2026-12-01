import { useEffect, useState } from "react";
import type { FolderListing } from "../../shared/types.ts";
import { listFolders } from "./api.ts";

interface Props {
  value: string;
  onChange: (next: string) => void;
  startDir: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}

/** Input with an inline clickable directory browser starting at `startDir`. */
export function FolderPicker({
  value,
  onChange,
  startDir,
  placeholder,
  required,
  disabled,
}: Props) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = (dir?: string) => {
    setError(null);
    listFolders(dir)
      .then(setListing)
      .catch((e: Error) => {
        // Fall back to default directory if the typed path does not exist yet.
        if (dir && dir !== startDir) {
          listFolders(startDir || undefined)
            .then(setListing)
            .catch((err: Error) => setError(err.message));
        } else {
          setError(e.message);
        }
      });
  };

  useEffect(() => {
    if (open) load(value.trim() || startDir || undefined);
  }, [open]);

  const choose = (dir: string) => {
    onChange(dir);
    setOpen(false);
  };

  return (
    <div className="folder-picker">
      <div className="folder-input">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder ?? (startDir || "/path/to/folder")}
          required={required}
          disabled={disabled}
        />
        {!required && value && !disabled && (
          <button
            type="button"
            className="quiet"
            title="Clear folder"
            onClick={() => onChange("")}
          >
            ×
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Browse"}
        </button>
      </div>
      {open && (
        <div className="folder-browser">
          {error && <p className="error">{error}</p>}
          {listing && (
            <>
              <div className="folder-bar">
                {listing.parent && (
                  <button
                    type="button"
                    className="quiet"
                    title="Up one folder"
                    onClick={() => load(listing.parent!)}
                  >
                    ↑ Up
                  </button>
                )}
                <code className="grow" title={listing.path}>
                  {listing.path}
                </code>
                <button
                  type="button"
                  className="primary"
                  onClick={() => choose(listing.path)}
                >
                  Use this
                </button>
              </div>
              {listing.dirs.length === 0 ? (
                <p className="muted folder-empty">No subfolders.</p>
              ) : (
                <ul className="folder-list">
                  {listing.dirs.map((dir) => (
                    <li key={dir.path}>
                      <button
                        type="button"
                        className="folder-name"
                        onClick={() => load(dir.path)}
                      >
                        {dir.name}/
                      </button>
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => choose(dir.path)}
                      >
                        Select
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
