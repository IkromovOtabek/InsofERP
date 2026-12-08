-- CreateTable
CREATE TABLE "_TeamExtraMembers" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_TeamExtraMembers_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_BrigadeExtraMembers" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_BrigadeExtraMembers_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_TeamExtraMembers_B_index" ON "_TeamExtraMembers"("B");

-- CreateIndex
CREATE INDEX "_BrigadeExtraMembers_B_index" ON "_BrigadeExtraMembers"("B");

-- AddForeignKey
ALTER TABLE "_TeamExtraMembers" ADD CONSTRAINT "_TeamExtraMembers_A_fkey" FOREIGN KEY ("A") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TeamExtraMembers" ADD CONSTRAINT "_TeamExtraMembers_B_fkey" FOREIGN KEY ("B") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_BrigadeExtraMembers" ADD CONSTRAINT "_BrigadeExtraMembers_A_fkey" FOREIGN KEY ("A") REFERENCES "Brigade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_BrigadeExtraMembers" ADD CONSTRAINT "_BrigadeExtraMembers_B_fkey" FOREIGN KEY ("B") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

