package service

import (
	"sync"
	"time"

	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

// proxyRateStaleAfter drops a source that stopped reporting (xray stopped, nodes gone),
// so its last rate does not stay on the dashboard.
const proxyRateStaleAfter = 20 * time.Second

type proxyRateSample struct {
	up, down float64
	at       time.Time
}

var proxyRates = struct {
	sync.Mutex
	bySource map[string]proxyRateSample
}{bySource: map[string]proxyRateSample{}}

// RecordProxyTraffic stores the bytes the proxy inbounds of one source (local Xray,
// remote nodes) moved over window, as that source's current rate.
func RecordProxyTraffic(source string, traffics []*xray.Traffic, window time.Duration) {
	if window <= 0 {
		return
	}
	var up, down int64
	for _, tr := range traffics {
		if tr != nil && tr.IsInbound && tr.Tag != "api" {
			up += tr.Up
			down += tr.Down
		}
	}
	seconds := window.Seconds()
	proxyRates.Lock()
	proxyRates.bySource[source] = proxyRateSample{up: float64(up) / seconds, down: float64(down) / seconds, at: time.Now()}
	proxyRates.Unlock()
}

// ProxyRate is the bytes per second clients currently push through every proxy inbound.
func ProxyRate() (up, down uint64) {
	now := time.Now()
	proxyRates.Lock()
	defer proxyRates.Unlock()
	var sumUp, sumDown float64
	for _, sample := range proxyRates.bySource {
		if now.Sub(sample.at) <= proxyRateStaleAfter {
			sumUp += sample.up
			sumDown += sample.down
		}
	}
	return uint64(sumUp), uint64(sumDown)
}
