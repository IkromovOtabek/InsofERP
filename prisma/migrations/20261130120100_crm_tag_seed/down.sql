DELETE FROM "CrmOption" WHERE "id" IN ('crmtag_saqlangan','crmtag_doimiy','crmtag_prays','crmtag_zayavka') AND NOT EXISTS (SELECT 1 FROM "CrmClientTag" t WHERE t."optionId" = "CrmOption"."id");
