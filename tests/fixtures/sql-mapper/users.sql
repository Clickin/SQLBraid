SELECT id FROM users /* 사용자 */
/*@braid where*/
  AND (team_id = ${team: number} OR owner_team = ${team})
  /*@braid if ${filter}*/
    AND name = ${name: string}
  /*@braid end*/
/*@braid end*/
