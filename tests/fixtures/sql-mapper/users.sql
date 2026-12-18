SELECT id FROM users
/*@braid where*/
  AND team_id = ${team}
  /*@braid if ${filter}*/
    AND name = ${name}
  /*@braid end*/
/*@braid end*/
