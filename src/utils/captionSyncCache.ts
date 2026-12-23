export interface PersonaWithCaptionsRef<T> {
  readonly id: string;
  readonly captions: readonly T[];
}

export interface DirtyCaptionSyncSelection<T, P> {
  dirtyPersonas: P[];
  nextCaptionRefs: Map<string, readonly T[]>;
}

/**
 * Filters personas to only those whose `captions` array reference changed since the last sync pass.
 * Builds a fresh `nextCaptionRefs` map so deleted personas are naturally garbage-collected.
 */
export function selectDirtyPersonasForCaptionSync<
  T,
  P extends PersonaWithCaptionsRef<T>,
>(
  personas: readonly P[],
  prevCaptionRefs: ReadonlyMap<string, readonly T[]>
): DirtyCaptionSyncSelection<T, P> {
  const dirtyPersonas: P[] = [];
  const nextCaptionRefs = new Map<string, readonly T[]>();

  for (const persona of personas) {
    nextCaptionRefs.set(persona.id, persona.captions);
    if (prevCaptionRefs.get(persona.id) !== persona.captions) {
      dirtyPersonas.push(persona);
    }
  }

  return { dirtyPersonas, nextCaptionRefs };
}
