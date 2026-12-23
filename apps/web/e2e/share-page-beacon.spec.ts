import { sharePageBeaconTests } from './share-page-beacon.ts'

// 合并前冒烟只留这一条（#469 审查指出的漏洞），其余两条在 share-page-beacon-nightly.spec.ts
sharePageBeaconTests('beforeHydration')
