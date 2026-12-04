import { useState } from "react";
import { ArrowDown, ArrowUp, FolderOpen, Trash2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useDirectoryFavorites } from "./useDirectoryFavorites";
import { api } from "@/lib/api";
import {
  DEFAULT_FILE_SEARCH_START_DIRECTORY, FILE_SEARCH_REQUIRED_MESSAGE, FILE_SEARCH_SETTINGS_CHANGED_EVENT,
  normalizeFileSearchStartingDirectory, readFileSearchStartingDirectory, saveFileSearchStartingDirectory, supportsFileSearch,
} from "@/lib/fileSearch";

export function FileSearchSettings({ enabled = true, onEnabledChange }) {
  const [path, setPath] = useState(readFileSearchStartingDirectory);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const supported = supportsFileSearch();
  const favorites = useDirectoryFavorites(supported);

  async function browse() {
    setBusy(true);
    setError("");
    try {
      const selected = await api.chooseDirectory();
      if (selected) setPath(selected);
    } catch (error) { setError(error?.message || String(error)); }
    finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const directory = await api.listSearchDirectory({ directory: normalizeFileSearchStartingDirectory(path) });
      const saved = saveFileSearchStartingDirectory(directory.path);
      setPath(saved);
      window.dispatchEvent(new Event(FILE_SEARCH_SETTINGS_CHANGED_EVENT));
      setNotice("Starting directory saved. File Search now opens here.");
    } catch (error) { setError(error?.message || String(error)); }
    finally { setBusy(false); }
  }

  return <form onSubmit={save}>
    <FieldSet className="gap-4 rounded-lg border p-4">
      <FieldLegend className="mb-0 px-1">File Search</FieldLegend>
      <label className="flex items-start gap-3">
        <Checkbox checked={enabled} disabled={busy} aria-label="Enable File Search"
          onCheckedChange={(checked) => {
            setError("");
            setNotice("");
            try { onEnabledChange(checked === true); }
            catch (error) { setError(error?.message || String(error)); }
          }} />
        <span className="grid gap-1">
          <span className="text-sm font-medium">Enable File Search</span>
          <span className="text-xs text-muted-foreground">Show File Search in the navigation. Your search preferences are preserved when disabled.</span>
        </span>
      </label>
      {enabled && (
        <>
          <Field>
            <FieldLabel htmlFor="file-search-start-directory">Starting directory</FieldLabel>
            <div className="flex gap-2">
              <Input id="file-search-start-directory" value={path} disabled={!supported || busy} onChange={(event) => setPath(event.target.value)} placeholder="~/Documents" />
              <Button type="button" variant="outline" disabled={!supported || busy} onClick={browse}><FolderOpen />Browse</Button>
            </div>
            <p className="text-xs text-muted-foreground">File Search starts in your Documents folder by default. Choose another directory or enter its full path. Saving also switches File Search to this directory.</p>
          </Field>
          <section className="space-y-2 border-t pt-4" aria-label="Favorite directories settings">
            <h3 className="text-sm font-medium">Favorite directories</h3>
            <p className="text-xs text-muted-foreground">Drag directories into the favorites bar in File Search, or add them here. Shortcuts are saved by Station.</p>
            <ul className="space-y-2">
              {favorites.paths.map((favorite, index) => <li key={favorite} className="flex min-w-0 items-center gap-2 rounded-md border p-2">
                <span className="min-w-0 flex-1 truncate text-xs" title={favorite}>{favorite}</span>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${favorite} up`} disabled={index === 0} onClick={() => { try { favorites.move(favorite, -1); } catch (error) { setError(error.message); } }}><ArrowUp /></Button>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Move ${favorite} down`} disabled={index === favorites.paths.length - 1} onClick={() => { try { favorites.move(favorite, 1); } catch (error) { setError(error.message); } }}><ArrowDown /></Button>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove shortcut ${favorite}`} onClick={() => { try { favorites.remove(favorite); } catch (error) { setError(error.message); } }}><Trash2 /></Button>
              </li>)}
            </ul>
            <Button type="button" variant="outline" size="sm" disabled={!supported || busy} onClick={async () => {
              setBusy(true); setError("");
              try { const selected = await api.chooseDirectory(); if (selected) await favorites.add([selected]); }
              catch (error) { setError(error.message); }
              finally { setBusy(false); }
            }}><FolderOpen />Add directory</Button>
            {favorites.error && <p className="text-xs text-destructive" role="alert">{favorites.error}</p>}
          </section>
          {!supported && <p className="text-sm text-muted-foreground">{FILE_SEARCH_REQUIRED_MESSAGE}</p>}
          <div className="flex gap-2">
            <Button type="submit" disabled={!supported || busy}>{busy ? "Working…" : "Save"}</Button>
            <Button type="button" variant="outline" disabled={!supported || busy} onClick={() => setPath(DEFAULT_FILE_SEARCH_START_DIRECTORY)}>Use Documents</Button>
          </div>
        </>
      )}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {notice && <p className="text-sm text-muted-foreground" role="status">{notice}</p>}
    </FieldSet>
  </form>;
}
