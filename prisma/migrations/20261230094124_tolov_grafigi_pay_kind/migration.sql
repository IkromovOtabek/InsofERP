-- AlterTable
ALTER TABLE "PlannedFlow" ADD COLUMN     "payKind" "PayMethod";

-- AlterTable
ALTER TABLE "RecurringPayment" ADD COLUMN     "payKind" "PayMethod";

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "payKind" "PayMethod";

