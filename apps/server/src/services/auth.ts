import { createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { AllergenSchema, CITY_DEFAULTS, CitySchema, DietSchema, normalizeAllergen } from "@twiggy/shared";
import { z } from "zod";
import { pool } from "../db/connection.js";
import { transaction } from "../db/transaction.js";
import { AppError } from "../errors.js";

const name = z.string().trim().min(1).max(160);
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).max(1024),
});
const profile = z.strictObject({
  city: CitySchema,
  diet: DietSchema,
  address: z.string().trim().min(1).max(1000),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  allergens: z.array(z.string().transform(normalizeAllergen).pipe(AllergenSchema))
    .transform((values) => [...new Set(values)]),
  budget: z.int().min(0).max(2147483647),
});
const evalInput = profile.partial().extend({ city: CitySchema, diet: DietSchema });
const signupInput = evalInput.extend({ ...credentials.shape, name, diet: DietSchema.default("veg") });
const patchInput = profile.extend({ name }).partial();

export type User = z.infer<typeof profile> & {
  id: string;
  name: string;
  email: string | null;
  is_eval_user: boolean;
  created_at: Date;
};

// Only these columns can become part of the authenticated user or an API profile.
export const userColumns = "id, name, email, city, address, lat, lng, diet, allergens, budget, is_eval_user, created_at";

const claims = z.strictObject({ sub: z.uuid(), iat: z.int(), exp: z.int() });
const lifetime = 7 * 24 * 60 * 60;

export function authSecret() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret === "change-me-to-a-long-random-secret") {
    throw new Error("Configure a private AUTH_SECRET before starting the API.");
  }
  return secret;
}

function signature(encoded: string) {
  return createHmac("sha256", authSecret()).update(encoded).digest("base64url");
}

export function signToken(userId: string): string {
  const iat = Math.floor(Date.now() / 1000);
  const encoded = Buffer.from(JSON.stringify({ sub: userId, iat, exp: iat + lifetime })).toString("base64url");
  return `${encoded}.${signature(encoded)}`;
}

export function verifyToken(token: string): string | null {
  const match = /^([A-Za-z0-9_-]{1,512})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const encoded = match[1]!;
  if (!timingSafeEqual(Buffer.from(match[2]!), Buffer.from(signature(encoded)))) return null;
  try {
    const { sub, iat, exp } = claims.parse(JSON.parse(Buffer.from(encoded, "base64url").toString()));
    const now = Math.floor(Date.now() / 1000);
    return iat <= now && now < exp && exp - iat === lifetime ? sub : null;
  } catch {
    return null;
  }
}

export async function getUser(id: string): Promise<User | undefined> {
  return (await pool.query<User>(`SELECT ${userColumns} FROM users WHERE id = $1`, [id])).rows[0];
}

const deriveKey = promisify(scrypt);

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64) as Buffer;
  return `${salt}:${key.toString("hex")}`;
}

async function createUser(input: z.infer<typeof evalInput>, name: string, email: string | null, hash: string | null) {
  const id = randomUUID();
  const token = signToken(id);
  const home = CITY_DEFAULTS[input.city];
  const user = await transaction(async (client) => {
    const result = await client.query<User>(
      `INSERT INTO users (id, name, email, password_hash, city, address, lat, lng, diet, allergens, budget, is_eval_user)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (email) DO NOTHING RETURNING ${userColumns}`,
      [id, name, email, hash, input.city, input.address ?? home.address, input.lat ?? home.lat,
        input.lng ?? home.lng, input.diet, JSON.stringify(input.allergens ?? []), input.budget ?? 500, email === null],
    );
    if (!result.rows[0]) throw new AppError(409, "EMAIL_IN_USE", "This email is already registered.");
    await client.query("INSERT INTO carts (id, user_id) VALUES ($1, $2)", [randomUUID(), id]);
    return result.rows[0];
  });
  return { user, token };
}

export async function signup(body: unknown) {
  const input = signupInput.parse(body);
  return createUser(input, input.name, input.email, await hashPassword(input.password));
}

export async function createEvalToken(body: unknown) {
  const { user, token } = await createUser(evalInput.parse(body), "Evaluation user", null, null);
  return { token, user_id: user.id, profile: user };
}

export async function login(body: unknown) {
  const { email, password } = credentials.parse(body);
  const result = await pool.query<User & { password_hash: string }>(
    `SELECT ${userColumns}, password_hash FROM users WHERE email = $1 AND is_eval_user = false`, [email],
  );
  const record = result.rows[0];
  // Run the same costly password check for an unknown email.
  const [salt, hex] = record?.password_hash?.split(":") ?? [];
  const key = await deriveKey(password, salt ?? "0".repeat(32), 64) as Buffer;
  const expected = Buffer.from(hex ?? "0".repeat(128), "hex");
  if (expected.length !== key.length || !timingSafeEqual(key, expected) || !record) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Incorrect email or password.");
  }
  const { password_hash, ...user } = record;
  return { token: signToken(user.id), user };
}

export async function patchProfile(user: User, body: unknown): Promise<User> {
  const input = patchInput.parse(body);
  const defaults = input.city && CITY_DEFAULTS[input.city];
  // Resolve city changes against the locked row so concurrent partial edits do not overwrite each other.
  const result = await pool.query<User>(
    `UPDATE users SET
       name = COALESCE($2, name), city = COALESCE($3, city),
       address = COALESCE($4, CASE WHEN city <> $3 THEN $5 ELSE address END),
       lat = COALESCE($6, CASE WHEN city <> $3 THEN $7::float8 ELSE lat END),
       lng = COALESCE($8, CASE WHEN city <> $3 THEN $9::float8 ELSE lng END),
       diet = COALESCE($10, diet), allergens = COALESCE($11::jsonb, allergens),
       budget = COALESCE($12, budget)
     WHERE id = $1 RETURNING ${userColumns}`,
    [user.id, input.name, input.city, input.address, defaults?.address, input.lat, defaults?.lat,
      input.lng, defaults?.lng, input.diet, JSON.stringify(input.allergens), input.budget],
  );
  if (!result.rows[0]) throw new AppError(401, "UNAUTHORIZED", "User no longer exists.");
  return result.rows[0];
}
