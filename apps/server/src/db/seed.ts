import { sql } from "drizzle-orm";
import { loadCatalog } from "./catalog.js";
import { db, pool } from "./connection.js";

type SeedCounts = {
  restaurants: number;
  closed_restaurants: number;
  dishes: number;
  min_spice_level: number;
  max_spice_level: number;
};

export async function seedDatabase(): Promise<SeedCounts> {
  const { restaurants, dishes } = await loadCatalog();

  return db.transaction(async (tx) => {
    // Bind each file as a single parameter. PostgreSQL maps JSON keys to typed
    // columns, keeping every description and allergen array as data.
    await tx.execute(sql`
      INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng,
                               rating, open_hours, is_open, price_band)
      SELECT id, name, city, cuisine, description, lat, lng,
             rating, open_hours, is_open, price_band
      FROM jsonb_populate_recordset(NULL::restaurants, ${JSON.stringify(restaurants)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        city = EXCLUDED.city,
        cuisine = EXCLUDED.cuisine,
        description = EXCLUDED.description,
        lat = EXCLUDED.lat,
        lng = EXCLUDED.lng,
        rating = EXCLUDED.rating,
        open_hours = EXCLUDED.open_hours,
        is_open = EXCLUDED.is_open,
        price_band = EXCLUDED.price_band
    `);

    await tx.execute(sql`
      INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly,
                          spice_level, allergens, price, prep_minutes, rating)
      SELECT id, restaurant_id, name, veg_type, jain_friendly,
             spice_level, allergens, price, prep_minutes, rating
      FROM jsonb_populate_recordset(NULL::dishes, ${JSON.stringify(dishes)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET
        restaurant_id = EXCLUDED.restaurant_id,
        name = EXCLUDED.name,
        veg_type = EXCLUDED.veg_type,
        jain_friendly = EXCLUDED.jain_friendly,
        spice_level = EXCLUDED.spice_level,
        allergens = EXCLUDED.allergens,
        price = EXCLUDED.price,
        prep_minutes = EXCLUDED.prep_minutes,
        rating = EXCLUDED.rating
    `);

    const result = await tx.execute<SeedCounts>(sql`
      SELECT (SELECT count(*)::int FROM restaurants) AS restaurants,
             (SELECT count(*)::int FROM restaurants WHERE NOT is_open) AS closed_restaurants,
             count(*)::int AS dishes,
             min(spice_level) AS min_spice_level,
             max(spice_level) AS max_spice_level
      FROM dishes
    `);
    const counts = result.rows[0];
    if (!counts) throw new Error("No catalog counts returned by PostgreSQL");
    return counts;
  });
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await seedDatabase(), null, 2));
  } finally {
    await pool.end();
  }
}
