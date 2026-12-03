---
title: 'Keep Alive 넌 도대체 뭐냐?'
date: '2026-12-04'
description: 'Express에서 NestJS로 옮긴 뒤 어드민에서 간헐적으로 나던 502의 원인과, keep-alive 시간을 맞추기까지의 과정을 공유합니다.'
tags: ['Node.js', 'NestJS', 'AWS', 'ALB', 'Backend']
category: '개발'
---

## 가끔씩만 나는 502

최근 CS 서비스에 대량 주문 기능을 추가하면서 어드민 백엔드를 Express에서 NestJS로 이관하는 작업을 진행했는데요. 기존 API 경로와 응답 형식을 그대로 유지했고, 배포 직후에도 별다른 문제 없이 정상적으로 동작하는 것을 확인했습니다.
그런데 얼마 지나지 않아 새벽에 Sentry 알림이 울렸습니다. 확인해 보니 CS 어드민 서비스에서 간헐적으로 502 Bad Gateway 에러가 발생하고 있었습니다.
장애의 원인을 파악하기 위해 직접 서비스에 접속해 재현을 시도했는데, 이상한 점이 하나 있었습니다. 실패했던 API를 다시 호출하면 아무 일도 없었다는 듯 정상적으로 응답한다는 것이었습니다.
특정 API에서만 발생하는 문제도 아니었고, 서버 애플리케이션 로그에도 별다른 에러가 남아 있지 않았습니다. 그래서 해당 요청들이 애플리케이션에 도달하기도 전에 실패하고 있을 가능성이 높다고 판단했습니다.
실패한 요청들을 모아 살펴보니 공통점이 하나 있었는데, 정상적으로 데이터를 받아온 화면에서 잠시 시간이 흐른 뒤 다음 동작을 수행할 때 간헐적으로 502 에러가 발생한다는 것이었습니다.

그렇게 애플리케이션 코드부터 서버의 연결 설정까지 하나씩 살펴보다가 발견한 것이 바로 Keep-Alive였습니다.

## Keep-Alive가 뭔가요?

Keep-Alive는 한 번 맺은 연결을 바로 종료하지 않고 유지함으로써 다음 통신에서 재사용하거나, 연결이 살아 있는지 확인하기 위해 사용되는 기술입니다.

그중 이번 장애와 관련된 것은 HTTP Keep-Alive입니다.

HTTP 통신에서 요청을 보낼 때마다 새로운 TCP 연결을 맺는다면, 매번 TCP 3-Way Handshake를 수행해야 합니다. HTTPS라면 연결 상황에 따라 TLS Handshake에 필요한 비용도 추가됩니다.

이러한 과정이 요청마다 반복된다면 불필요한 네트워크 비용과 지연 시간이 발생하게 됩니다.

HTTP Keep-Alive는 이렇게 새로운 연결을 생성하는 비용을 줄이고 네트워크 통신의 효율을 높이기 위해 사용되며, HTTP/1.1부터는 기본적으로 활성화되어 있습니다.

<video src="./keepalive_reuse.mp4" autoplay loop muted playsinline style="width: 100%; display: block; margin: 0 auto; border-radius: 0;"></video>

#### 로드 밸런서에서는?

ALB 역시 사용자의 요청을 받을 때마다 백엔드 서버와 새로운 TCP 연결을 맺지는 않습니다. 한 번 맺은 연결을 유지하고, 이후 들어오는 요청에도 기존 연결을 재사용합니다. 하지만 아무런 요청도 들어오지 않는 연결을 무한정 유지할 수는 없습니다. 연결을 유지하는 데에도 소켓과 메모리 등의 서버 리소스가 사용되기 때문입니다. 그래서 일정 시간 동안 데이터가 오가지 않으면 연결을 종료하는 Idle Timeout(기본 60초)이라는 설정이 존재합니다.

즉, 별도의 설정이 없다면 ALB는 유휴 상태인 연결을 최대 60초 동안 유지할 수 있습니다. 그렇다면 반대편에 있는 Node.js 서버는 이 연결을 얼마나 오래 유지하고 있었을까요?

## Node.js의 Keep-Alive

Node.js의 HTTP 서버에는 `keepAliveTimeout`이라는 설정이 있습니다. 서버가 마지막 응답을 전송한 뒤, 다음 요청을 얼마나 기다렸다가 연결을 종료할 것인지를 결정하는 값입니다.
[Node 공식 문서](https://nodejs.org/api/http.html#serverkeepalivetimeout)를 살펴보면 다음과 같은 내용을 확인할 수 있습니다.

- `server.keepAliveTimeout`
- **단위**: 밀리초(ms)
- **기본값**: 5000ms (5초)

여기서 문제가 발생합니다.

ALB의 Idle Timeout 기본값은 60초인 반면, Node.js의 Keep-Alive Timeout 기본값은 5초입니다. 두 시스템이 동일한 TCP 연결을 서로 다른 시간 동안 유지하고 있었던 것입니다. 일반적인 상황이라면, 하나의 요청이 끝나고 약 5초 동안 추가 요청이 들어오지 않을 때 Node.js는 유휴 상태의 연결을 종료합니다. 이때 ALB도 연결이 종료되었다는 사실을 확인하고, 다음 요청이 들어왔을 때 새로운 연결을 생성하면 됩니다. 문제는 ALB가 기존 연결을 통해 요청을 전달하는 도중 Node.js가 연결을 종료하는 경우입니다. 이때 ALB는 백엔드 서버로부터 정상적인 HTTP 응답을 받지 못하고, 결과적으로 사용자에게 502 Bad Gateway 에러를 반환하게 됩니다.

<video src="./keepalive_502_timeline.mp4" autoplay loop muted playsinline style="width: 100%; display: block; margin: 0 auto; border-radius: 0;"></video>

즉, Node.js가 연결을 종료하는 시점과 ALB가 연결을 재사용하는 시점이 맞물리면 요청이 실패할 수 있습니다.

[AWS의 502 트러블슈팅 공식 문서](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues)에서도 이러한 상황을 502 에러가 발생하는 원인 중 하나로 설명하고 있습니다.

> The target closed the connection with a TCP RST or a TCP FIN while the load balancer had an outstanding request to the target. Check whether the keep-alive duration of the target is shorter than the idle timeout value of the load balancer.
>
> 로드 밸런서가 대상에 보낸 요청이 처리되는 중에 대상이 TCP RST 또는 TCP FIN으로 연결을 닫았습니다. 대상의 keep-alive 지속 시간이 로드 밸런서의 유휴 제한 시간 값보다 짧은지 확인하세요.

결국 문제는 API의 비즈니스 로직이 아닌, ALB와 Node.js 사이의 연결 수명에 대한 설정 차이에 있었습니다.

## 그런데 왜 이관 전에는 괜찮았을까?

여기서 한 가지 의문이 들었습니다.

Express와 NestJS 모두 Node.js 위에서 동작하고, 동일한 ALB와 Node.js 버전을 사용하고 있었는데 왜 Express를 사용하던 시절에는 이러한 문제가 발생하지 않았을까요?

옛 코드를 다시 열어 보니 서버를 띄우는 부분에서 keep-alive 시간을 직접 늘려 두고 있었습니다.

```ts
const server = app.listen(port);
server.keepAliveTimeout = 120_000;
```

기존 Express 서버에서는 ALB의 Idle Timeout이 Node.js의 Keep-Alive Timeout보다 짧았기 때문에, 유휴 연결을 ALB가 먼저 정리할 수 있는 구조였습니다.

아마 이전에도 비슷한 문제를 방지하기 위해 추가해 둔 설정이었을 것 같습니다.

하지만 해당 설정이 별다른 주석 없이 서버 초기화 코드에 섞여 있다 보니, NestJS로 이관하는 과정에서 자연스럽게 누락되었습니다. NestJS 역시 Express 어댑터를 사용한다면 내부적으로 Node.js HTTP 서버를 사용합니다. 따라서 Keep-Alive Timeout을 따로 설정하지 않으면 Node.js의 기본값인 5초가 그대로 적용되고, 이것이 이번 문제의 원인이었습니다.

## 그래서 어떻게 해결했나요?

비슷한 문제를 겪은 사례들을 찾아보니 해결 방법은 크게 두 가지로 나뉘었습니다.

#### 첫 번째, Keep-Alive를 사용하지 않는 방법

응답마다 `Connection: close` 헤더를 추가하면 ALB는 응답을 받은 뒤 해당 연결을 재사용하지 않고, 다음 요청이 들어올 때 새로운 연결을 맺게 됩니다. 기존 연결을 재사용하지 않기 때문에 이번 문제의 원인이었던 연결 종료와 재사용 사이의 경쟁 상태를 방지할 수 있습니다.

```ts
app.use((req, res, next) => {
  res.setHeader('Connection', 'close');
  next();
});
```

처음에는 이 방법을 적용할까 생각했습니다. 어드민 서비스의 특성상 트래픽이 많지 않아 매번 새로운 연결을 맺더라도 큰 부담이 없을 것이라고 판단했고, 굳이 연결을 유지해야 할 이유가 있을까 싶었기 때문입니다. 실제로 작은 테스트 서버를 띄워 확인해 보니, 기본 설정에서는 기존 연결이 재사용되는 반면 `Connection: close` 헤더를 추가한 경우에는 응답이 끝날 때마다 연결이 종료되는 것을 확인할 수 있었습니다.

#### 두 번째, 서버의 Keep-Alive Timeout을 늘리는 방법

서버의 Keep-Alive Timeout을 ALB의 Idle Timeout보다 길게 설정하는 방법입니다. 앞서 살펴본 AWS 공식 문서에서도 애플리케이션의 연결 유지 시간을 ALB의 Idle Timeout보다 길게 설정할 것을 권장하고 있습니다. 유휴 상태에 있는 연결을 Node.js보다 ALB가 먼저 정리하도록 함으로써, ALB가 재사용하려는 연결을 서버가 먼저 종료하는 상황을 방지하는 방식입니다.

## 역시 AWS 공식 문서대로 가는 게 편하지

결국 두 번째 방법을 선택했습니다.

`Connection: close`를 사용하는 방법도 이번 문제를 해결할 수 있지만, Keep-Alive가 제공하는 연결 재사용의 이점까지 포기해야 한다는 단점이 있었습니다. 무엇보다 기존 Express 서버에서도 이미 Keep-Alive Timeout을 늘리는 방식으로 문제를 방지하고 있었고, AWS에서도 권장하는 방식이었기에 굳이 연결 재사용을 비활성화하기보다는 기존 설정의 의도를 이어가는 것이 낫겠다고 판단했습니다.

이에 따라 `keepAliveTimeout`은 ALB의 Idle Timeout인 60초보다 5초의 여유를 둔 65초로 설정했습니다.

```ts
const server = app.getHttpServer();

// ALB Idle Timeout(60초)보다 길게 설정하여
// 유휴 연결의 종료 및 재사용 과정에서 발생하는 502 방지
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
```

추가로 `headersTimeout`도 66초로 설정했습니다. Keep-Alive Timeout을 조정하는 과정에서 다른 Timeout 설정에 의해 연결이 종료될 가능성도 함께 고려했기 때문입니다. `headersTimeout`은 HTTP 요청의 전체 헤더를 수신하기까지 허용하는 시간으로, keepAliveTimeout보다 반드시 길게 설정해야 하는 것은 아니지만, 이번에는 예방적인 차원에서 1초의 여유를 두었습니다.

설정을 변경한 뒤 기존에 문제가 발생했던 상황을 다시 재현해 보았고, 이후 Sentry를 통해 모니터링하면서 동일한 502 에러가 더 이상 발생하지 않는 것을 확인했고 해당 이슈는 잘 마무리 할 수 있었습니다.

## 마치며

요즘 AI가 많이 발전하면서 하나의 서비스를 처음부터 끝까지 맡아 개발하는 일이 많아졌습니다. 프론트엔드뿐만 아니라 백엔드와 인프라까지 함께 다루다 보니 아직 제가 모르는 부분이 많다는 것을 느끼곤 하는데요.
이번 문제 역시 Express에서 NestJS로 이관하는 과정에서 만난 재미있는 문제였습니다. 처음에는 단순히 기존 API와 비즈니스 로직을 그대로 옮기면 된다고 생각했지만, 프레임워크를 이관할 때는 기존 코드가 어떤 환경에서 동작하고 있었는지, 그리고 사소해 보이는 설정 하나에도 어떤 의도가 담겨 있는지 함께 살펴봐야 한다는 것을 배웠습니다.

프론트엔드를 개발할 때는 단순히 API 호출의 실패로만 마주했던 502 에러를, 이번에는 서버와 로드 밸런서 사이의 TCP 연결까지 살펴보며 해결할 수 있었습니다.
하나의 서비스를 온전히 맡아 개발하면서 이렇게 재미있는 문제들을 마주하고, 그 과정에서 새로운 것들을 배우며 성장할 수 있다는 점에 감사함을 느끼며 글을 마무리하겠습니다.

## 참고 자료

- [Node.js: server.keepAliveTimeout](https://nodejs.org/api/http.html#serverkeepalivetimeout)
- [Node.js: server.headersTimeout](https://nodejs.org/api/http.html#serverheaderstimeout)
- [Node.js: new Agent(\[options\])](https://nodejs.org/api/http.html#new-agentoptions)
- [AWS: Application Load Balancer의 연결 유휴 제한 시간](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/application-load-balancers.html#connection-idle-timeout)
- [AWS: Application Load Balancer 문제 해결 - HTTP 502](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#http-502-issues)
