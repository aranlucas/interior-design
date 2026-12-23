import { aiConnection } from "./ai-provider.server";
import { ENV } from "varlock/env";
import { defaultImageModel } from "./image-settings";
import { user, devBypass } from "./auth.server";
import type { Session } from "./studio-client";
import { designById, ownerPrefix, roomById, roomSummaries } from "./storage.server";
import { recentDesigns, summarizeDesign, type StudioRoom } from "./design-history";

export async function readSession(request: Request) {
  const identity = await user(request);
  const ai = aiConnection();
  return {
    user: identity,
    local: devBypass(),
    authConfigured: !!ENV.AUTH_CLIENT_ID,
    generationConfigured: !!ai.apiKey,
    ...(ai.routed ? { viaZeroRouter: true } : {}),
    imageModel: defaultImageModel,
  };
}

// A single owner's subject can be the entire sensitive access list. Keep it
// available for server queries and send only the name used by the top bar.
export function browserSession({ user, ...settings }: Session): Session {
  return { ...settings, user: user && { name: user.name } };
}

export async function readStudio(request: Request) {
  const session = await readSession(request);
  return {
    session,
    rooms: session.user ? roomSummaries(session.user.sub) : [],
  };
}

export async function readStudioRooms(request: Request) {
  const identity = await user(request);
  return identity ? roomSummaries(identity.sub) : [];
}

export function studioRoomById(owner: string, id: string): StudioRoom | undefined {
  const room = roomById(owner, id);
  if (!room || room.designs.length <= recentDesigns) return room;
  const mediaPrefix = ownerPrefix(owner) + id + "/";
  return {
    ...room,
    mediaPrefix,
    designs: room.designs.map((d, i) => (i < recentDesigns ? d : summarizeDesign(d, mediaPrefix))),
  };
}

export async function readStudioDesign(request: Request, roomId: string, designId: string) {
  const identity = await user(request);
  const design = identity && designById(identity.sub, roomId, designId);
  if (!design) throw new Response("Design not found", { status: 404 });
  return design;
}

export async function readStudioRoom(request: Request, id: string) {
  const identity = await user(request);
  const room = identity && studioRoomById(identity.sub, id);
  if (!room) throw new Response("Room not found", { status: 404 });
  return room;
}
