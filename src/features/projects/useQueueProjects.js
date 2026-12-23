import { useCallback, useEffect, useMemo, useState } from "react";

import { api } from "@/lib/api";
import { indexTrelloBoardProjects, projectForQueueEntry, queueEntryInput } from "@/lib/queueProjects";
import { parseSmartInput } from "@/lib/smartInputParser";

export function useQueueProjects(projects, entries, refreshKey = 0) {
  const [resources, setResources] = useState([]);
  const [trelloTickets, setTrelloTickets] = useState([]);
  const trelloBoardProjects = useMemo(() => indexTrelloBoardProjects(entries), [entries]);

  useEffect(() => {
    let active = true;
    Promise.allSettled(projects.map((project) => api.listProjectResources({ projectId: project.id })))
      .then((groups) => {
        if (!active) return;
        const failedProjects = new Set();
        const loadedResources = groups.flatMap((result, index) => {
          if (result.status === "fulfilled") return result.value;
          failedProjects.add(projects[index].id);
          console.error(result.reason);
          return [];
        });
        setResources((current) => [
          ...loadedResources,
          ...current.filter((resource) => failedProjects.has(resource.projectId)),
        ]);
      });
    return () => { active = false; };
  }, [projects, refreshKey]);

  const trelloUrls = useMemo(() => resources.some((resource) => resource.kind === "trello_board")
    ? [...new Set(entries.filter((entry) => !entry.item?.sourceShortLink && !projectForQueueEntry(entry, projects, resources))
      .map(queueEntryInput)
      .map((input) => parseSmartInput(input))
      .filter((parsed) => parsed.kind === "trello_card")
      .map((parsed) => parsed.url))]
    : [], [entries, projects, resources]);
  const trelloUrlKey = JSON.stringify(trelloUrls);

  useEffect(() => {
    let active = true;
    setTrelloTickets([]);
    const urls = JSON.parse(trelloUrlKey);
    if (urls.length) {
      api.resolveTrelloTickets({ urls })
        .then((result) => { if (active) setTrelloTickets(result.tickets || []); })
        .catch(console.error);
    }
    return () => { active = false; };
  }, [trelloUrlKey]);

  return useCallback((entry) => projectForQueueEntry(entry, projects, resources, trelloTickets, trelloBoardProjects),
    [projects, resources, trelloTickets, trelloBoardProjects]);
}
