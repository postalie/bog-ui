package web

import "github.com/mhsanaei/3x-ui/v3/internal/web/job"

// reloadAlarmJobs keeps the CPU and memory alarm samplers scheduled only while a
// notifier (Telegram or email) wants cpu.high / memory.high; rerun after every settings save.
func (s *Server) reloadAlarmJobs() {
	s.alarmScheduleMu.Lock()
	defer s.alarmScheduleMu.Unlock()
	if s.cron == nil {
		return
	}
	if s.alarmScheduler != s.cron {
		s.alarmScheduler = s.cron
		s.cpuAlarmEntryID, s.memoryAlarmEntryID = 0, 0
	}
	if s.cpuAlarmWanted() {
		if s.cpuAlarmEntryID == 0 {
			s.cpuAlarmEntryID, _ = s.cron.AddJob(cadenceCPUAlarm, job.NewCheckCpuJob())
		}
	} else if s.cpuAlarmEntryID != 0 {
		s.cron.Remove(s.cpuAlarmEntryID)
		s.cpuAlarmEntryID = 0
	}
	if s.memoryAlarmWanted() {
		if s.memoryAlarmEntryID == 0 {
			s.memoryAlarmEntryID, _ = s.cron.AddJob(cadenceMemoryAlarm, job.NewCheckMemJob())
		}
	} else if s.memoryAlarmEntryID != 0 {
		s.cron.Remove(s.memoryAlarmEntryID)
		s.memoryAlarmEntryID = 0
	}
}
