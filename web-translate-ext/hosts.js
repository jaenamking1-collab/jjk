// 저절로 꺼지는 곳: 은행·증권·카드·결제·코인. 단추 오른쪽 클릭 메뉴로 사이트마다 바꿀 수 있다.
const ENDS = `
upbit.com bithumb.com coinone.co.kr korbit.co.kr gopax.co.kr binance.com okx.com coinbase.com kraken.com bybit.com bitget.com gate.io gate.com kucoin.com mexc.com htx.com
metamask.io phantom.app phantom.com kaiawallet.io klipwallet.com uniswap.org opensea.io rabby.io trustwallet.com ledger.com trezor.io
kbstar.com shinhan.com wooribank.com hanabank.com kebhana.com ibk.co.kr nonghyup.com epostbank.go.kr epostbank.kr kfcc.co.kr cu.co.kr suhyup-bank.com sc.co.kr citibank.co.kr standardchartered.co.kr busanbank.co.kr dgb.co.kr imbank.co.kr kjbank.com jbbank.co.kr knbank.co.kr kdb.co.kr
kakaobank.com kbanknow.com tossbank.com toss.im tossinvest.com kakaopay.com kakaopaysec.com pay.naver.com payco.com
miraeasset.com samsungpop.com kbsec.com nhqv.com nhsec.com truefriend.com koreainvestment.com kiwoom.com shinhansec.com shinhaninvest.com hanaw.com daishin.com yuantakorea.com meritz.com imeritz.com eugenefn.com hmsec.com hi-ib.com sks.co.kr dbsec.co.kr ls-sec.co.kr kyobotrade.com hanwhawm.com
samsungcard.com hyundaicard.com lottecard.co.kr wooricard.com hanacard.co.kr bccard.com kbcard.com shinhancard.com
hometax.go.kr wetax.go.kr ktcu.or.kr nps.or.kr
paypal.com stripe.com wise.com revolut.com chase.com bankofamerica.com wellsfargo.com citi.com hsbc.com capitalone.com americanexpress.com
schwab.com fidelity.com interactivebrokers.com robinhood.com etrade.com vanguard.com webull.com
`.trim().split(/\s+/);
const HUMAN = /(^|\.)(hcaptcha\.com|recaptcha\.net|challenges\.cloudflare\.com)$/;   // 사람인지 묻는 창은 건드리지 않는다

export function autoOff(host) {
  host = (host || '').toLowerCase();
  return ENDS.some((e) => host === e || host.endsWith('.' + e)) || /(^|[.-])[a-z]*(bank|securities)\./.test(host) || HUMAN.test(host);
}
