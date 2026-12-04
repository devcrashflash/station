import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { readDirectoryFavorites, saveDirectoryFavorites } from "@/lib/directoryFavorites";

const CHANGED = "file-search-directory-favorites-changed";
export function useDirectoryFavorites(supported) {
  const [paths, setPaths] = useState(readDirectoryFavorites);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const refresh = () => setPaths(readDirectoryFavorites());
    window.addEventListener(CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener(CHANGED, refresh); window.removeEventListener("storage", refresh); };
  }, []);
  useEffect(() => {
    let canceled = false;
    if (!supported) return;
    api.describeSearchDirectories(paths).then(directories => {
      if (canceled) return;
      const byPath = new Map(directories.map(entry => [entry.path, entry]));
      setEntries(paths.map(path => byPath.get(path) || { name: path.split("/").at(-1) || "Mac", path, isDirectory: true }));
      setError("");
    }).catch(error => { if (!canceled) setError(error?.message || String(error)); });
    return () => { canceled = true; };
  }, [paths, supported]);
  function commit(next) {
    saveDirectoryFavorites(next);
    window.dispatchEvent(new Event(CHANGED));
  }
  return {
    entries, paths, error,
    async add(inputs) {
      const directories = await api.describeSearchDirectories(inputs);
      if (!directories.length) throw new Error("Drop or choose an accessible directory to add a shortcut.");
      commit([...readDirectoryFavorites(), ...directories.map(entry => entry.path)]);
      return directories;
    },
    remove(path) { commit(readDirectoryFavorites().filter(item => item !== path)); },
    move(path, offset) {
      const next = readDirectoryFavorites();
      const index = next.indexOf(path), target = index + offset;
      if (index < 0 || target < 0 || target >= next.length) return;
      [next[index], next[target]] = [next[target], next[index]];
      commit(next);
    },
  };
}
