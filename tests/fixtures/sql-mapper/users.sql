SELECT id FROM users /* 사용자 */
/*@braid where*/
  AND team_id = ${team: number}
  /*@braid if ${filter}*/
    AND name = ${name: string}
  /*@braid end*/
/*@braid end*/
