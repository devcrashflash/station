import { useState } from "react";
import { Archive, BookOpen, Camera, ChevronDown, ChevronUp, Clapperboard, File, FileCode, FileText, Image, Layers, Music, Paintbrush, PanelsTopLeft, PenTool, Presentation, Sheet, Star, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FILE_SEARCH_TYPES, quickFileSearchTypes, readFileSearchFavorites, saveFileSearchFavorites } from "@/lib/fileSearch";

export const fileTypeIcons = { file: File, image: Image, document: FileText, text: FileText, code: FileCode, spreadsheet: Sheet, presentation: Presentation, audio: Music, video: Video, archive: Archive, adobe: Layers, photoshop: Paintbrush, illustrator: PenTool, indesign: BookOpen, effects: Clapperboard, camera: Camera, design: PanelsTopLeft };

export function FileTypeFilters({ value, onChange, disabled, onNotice }) {
  const [favorites, setFavorites] = useState(readFileSearchFavorites);
  const [expanded, setExpanded] = useState(false);
  const quickTypes = quickFileSearchTypes(value, favorites);

  function toggleFavorite(type) {
    try {
      const next = favorites.includes(type.id) ? favorites.filter((id) => id !== type.id) : [...favorites, type.id];
      setFavorites(saveFileSearchFavorites(next));
    } catch (error) {
      onNotice(`Could not save file type favorites: ${error?.message || String(error)}`);
    }
  }

  function typeButton(type) {
    const Icon = fileTypeIcons[type.icon];
    return <Button key={type.id} size="xs" type="button" className="min-w-0 flex-1 justify-start" variant={value === type.id ? "secondary" : "ghost"} aria-pressed={value === type.id} disabled={disabled} onClick={() => onChange(type.id)}><Icon /><span className="truncate">{type.label}</span></Button>;
  }

  return <div className="space-y-2" role="group" aria-label="File type filters">
    <div className="space-y-2">
      <h3 className="text-xs font-medium">Types</h3>
      <div className="grid gap-1" role="group" aria-label="Quick file types">{quickTypes.map(typeButton)}</div>
      <Button size="xs" type="button" variant="outline" className="w-full" aria-expanded={expanded} aria-controls="file-search-type-options" onClick={() => setExpanded(!expanded)}>{expanded ? <ChevronUp /> : <ChevronDown />}{expanded ? "Fewer types" : "More types"}</Button>
    </div>
    {expanded && <div id="file-search-type-options" className="space-y-1.5 border-t pt-2">
      <p className="text-[11px] text-muted-foreground">Star file types to keep them in the quick filters.</p>
      <div className="grid gap-1" role="group" aria-label="All file types">
        {FILE_SEARCH_TYPES.filter((type) => type.id !== "all").map((type) => {
          const favorite = favorites.includes(type.id);
          return <div key={type.id} className="flex min-w-0 items-center rounded-md border bg-background">
            {typeButton(type)}
            <Button size="icon-xs" type="button" variant="ghost" disabled={disabled} aria-pressed={favorite} title={favorite ? `Remove ${type.label} from favorites` : `Add ${type.label} to favorites`} aria-label={favorite ? `Remove ${type.label} from favorites` : `Add ${type.label} to favorites`} onClick={() => toggleFavorite(type)}>
              <Star className={favorite ? "fill-amber-400 text-amber-600" : "text-muted-foreground"} />
            </Button>
          </div>;
        })}
      </div>
    </div>}
  </div>;
}
