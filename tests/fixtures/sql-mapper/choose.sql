SELECT
/*@braid choose*/
  /*@braid when ${first}*/ ${value: string | null}
  /*@braid when ${second}*/ ${other: number}
  /*@braid otherwise*/ ${value}
/*@braid end*/
