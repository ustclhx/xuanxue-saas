import { sharePageBeaconTests } from './share-page-beacon.ts'

// 默认配置的用例，由夜间全量（nightly.yml 的 full-1 / full-2）运行，不进合并前冒烟
sharePageBeaconTests('insertedLate', 'started')
