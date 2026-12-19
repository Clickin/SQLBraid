# user's filter
SELECT `col--1` FROM users
/*@braid if ${active}*/ WHERE name = ${name: string} /*@braid end*/
