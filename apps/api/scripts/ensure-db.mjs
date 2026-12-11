// Creates the database named in DATABASE_URL if it does not exist yet.
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const target = new URL(url);
const name = decodeURIComponent(target.pathname.slice(1));
if (!/^[\w-]+$/.test(name)) {
  console.error(`Refusing unusual database name: ${name}`);
  process.exit(1);
}
const admin = new URL(url);
admin.pathname = '/postgres';
admin.search = '';

const prisma = new PrismaClient({ datasourceUrl: admin.toString() });
try {
  const rows = await prisma.$queryRaw`SELECT 1 FROM pg_database WHERE datname = ${name}`;
  if (rows.length === 0) {
    await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    console.log(`Created database ${name}`);
  }
} finally {
  await prisma.$disconnect();
}
