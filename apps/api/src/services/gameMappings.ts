import { Firestore } from '@google-cloud/firestore';
import { LEGACY_PROVIDER_ID } from '@stream/proxy';

export interface GameMapping {
  id: string;
  league: string;
  label: string; // e.g. "Bears at Packers" — shown in place of/alongside the channel name
  streamId: number;
  createdBy: string;
  updatedAt: string;
  /** Stream ids are provider-specific. Legacy records without it belong to 'primary'. */
  providerId: string;
}

interface GameMappingDoc {
  league: string;
  label: string;
  streamId: number;
  createdBy: string;
  updatedAt: string;
  providerId?: string;
}

const COLLECTION = 'game-mappings';

function toMapping(id: string, d: GameMappingDoc): GameMapping {
  return { id, ...d, providerId: d.providerId ?? LEGACY_PROVIDER_ID };
}

export class GameMappingStore {
  private db = new Firestore();

  /** All mappings across providers (the registry splits them per provider). */
  async listAll(): Promise<GameMapping[]> {
    const snap = await this.db.collection(COLLECTION).orderBy('updatedAt', 'desc').get();
    return snap.docs.map((d) => toMapping(d.id, d.data() as GameMappingDoc));
  }

  async list(providerId: string): Promise<GameMapping[]> {
    return (await this.listAll()).filter((m) => m.providerId === providerId);
  }

  async upsert(input: {
    providerId: string;
    league: string;
    label: string;
    streamId: number;
    createdBy: string;
  }): Promise<GameMapping> {
    const doc: GameMappingDoc = { ...input, updatedAt: new Date().toISOString() };
    const ref = await this.db.collection(COLLECTION).add(doc);
    return toMapping(ref.id, doc);
  }

  /** Deletes only if the mapping belongs to the given provider. Returns false if not found / other provider. */
  async delete(id: string, providerId: string): Promise<boolean> {
    const ref = this.db.collection(COLLECTION).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return false;
    if (toMapping(snap.id, snap.data() as GameMappingDoc).providerId !== providerId) return false;
    await ref.delete();
    return true;
  }
}
