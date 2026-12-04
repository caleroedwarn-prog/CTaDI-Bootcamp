import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

export const REGISTRATION_FEE = 3100;
export const CURRENCY = 'XAF';
export const VALID_TRACKS = ['C/C++', 'Python', 'Python/C++'];

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and configure it.');
  process.exit(1);
}

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export async function query(text, params) {
  return pool.query(text, params);
}
