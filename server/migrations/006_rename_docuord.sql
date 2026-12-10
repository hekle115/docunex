-- El nombre interno del proyecto pasa a DocuOrd. Los índices y columnas que usan la función la siguen usando.
ALTER FUNCTION legajo_unaccent(text) RENAME TO docuord_unaccent;
