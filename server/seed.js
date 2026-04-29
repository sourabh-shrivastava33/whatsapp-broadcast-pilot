import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import dotenv from "dotenv";
dotenv.config();

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const ACCESS_TOKEN =
  "REMOVED_TOKEN";
const WABA_ID = "000000000000000";
const PHONE_NUMBER_ID = "000000000000000";

async function main() {
  // Create Account
  const account = await prisma.account.upsert({
    where: { phoneNumberId: PHONE_NUMBER_ID },
    update: {
      displayName: "Real WhatsApp Account",
      accessToken: ACCESS_TOKEN,
      wabaId: WABA_ID,
      isActive: true,
      displayPhoneNumber: "+1 555-633-2297",
    },
    create: {
      displayName: "Real WhatsApp Account",
      phoneNumberId: PHONE_NUMBER_ID,
      accessToken: ACCESS_TOKEN,
      wabaId: WABA_ID,
      isActive: true,
      displayPhoneNumber: "+1 555-633-2297",
    },
  });
  console.log("Account created:", account.id);

  // Create Contact
  const contact = await prisma.contact.upsert({
    where: { phone: "910000000000" },
    update: { name: "Target User" },
    create: { name: "Target User", phone: "910000000000", tags: ["test"] },
  });
  console.log("Contact created:", contact.id);

  await prisma.$disconnect();
}

main().catch(console.error);
