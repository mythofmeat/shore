Feature: Connections to the daemon
  Browsers, the desktop app, command lines and scripts all reach the daemon at
  one address. They are its clients. Several can be used at the same time, and
  all of them see the same characters and threads.

  Rule: At first only the daemon's own computer can connect

    Scenario: The address of a new installation
      Given the config says nothing about an address
      When Shore starts
      Then it takes connections at "127.0.0.1:7340", which only its own computer can reach

    Scenario: The user opens it to the network
      Given "daemon.web.bind_addr" is "0.0.0.0:7340"
      When a browser on another computer opens Shore, by any name or address that leads there
      Then it can sign in and use Shore

    Scenario Outline: The daemon was told to take no connections
      Given "daemon.web.enabled" is false
      When the user runs "<command>"
      Then <result>

      Examples:
        | command                            | result                                           |
        | shore daemon                       | the daemon runs, but no client can connect to it |
        | shore daemon --addr 127.0.0.1:7340 | the daemon takes connections at that address     |

    Scenario: The daemon serves HTTPS itself
      Given "daemon.web.tls_cert" and "daemon.web.tls_key" name a certificate and its key
      When Shore starts
      Then it takes connections over HTTPS

    Scenario Outline: A setting that can't work
      Given <setting>
      When Shore starts
      Then Shore refuses to start, and says what is wrong

      Examples:
        | setting                                                     |
        | "daemon.web.tls_cert" is set and "daemon.web.tls_key" isn't |
        | "daemon.web.public_origin" is "https://shore.example/app"   |
        | "daemon.web.bind_addr" has no port                          |

  Rule: Only Shore's own page can use a browser's sign-in

    Scenario: Another website tries
      Given a browser is signed in to Shore
      When a page of another website in that browser sends a request to the daemon
      Then Shore refuses it

    Scenario: A proxy in front of Shore that keeps the address
      Given an HTTPS proxy passes on the address that the browser asked for
      When the user opens Shore through it
      Then it works without a setting

    Scenario: A proxy that hides the address
      Given a proxy asks the daemon for another address than the browser asked for
      When the user signs in through it
      Then Shore refuses, names both addresses and says to set "daemon.web.public_origin" or fix the proxy

  Rule: All clients see the same conversations

    Background:
      Given the character "ada"
      And ada has the threads "Garden" and "Roof"

    Scenario: Two clients on one thread
      Given "Garden" is open in two clients
      When the user sends "Hello" in one of them
      Then the other shows the message as well

    Scenario: A client on another thread
      Given one client has "Garden" open and another has "Roof"
      When ada finishes a reply in "Garden"
      Then the client on "Roof" isn't sent the reply
      But it is told how many unread replies "Garden" has

    Scenario: A client asks for a thread that isn't there
      When a client connects and asks for a thread that ada doesn't have
      Then it gets the thread of ada's that opens when none is named

  Rule: A client that goes away doesn't stop a reply or a change that it asked for

    Scenario: The connection is lost in the middle of a reply
      Given the character "ada", which is writing a reply to a message from a client
      When that client loses its connection and connects again
      Then ada has gone on writing in the meantime
      And the client gets everything written so far, and the rest as it is written

    Scenario: A browser comes back
      Given a browser asked for a compaction and lost its connection
      When it connects again after the compaction has finished
      Then it is told once how the compaction ended

    Scenario: The daemon goes down before it has finished
      Given a browser asked for a compaction, and the daemon was killed before that was done
      When the browser connects to the daemon again
      Then it is told that nobody knows how the compaction ended

  Rule: A client is told when it can't go on

    Scenario: The daemon stops
      Given several clients are connected
      When the daemon stops
      Then each is told so before its connection closes

    Scenario: A client doesn't keep up
      Given a browser reads much more slowly than Shore sends
      When more than "daemon.web.max_queued_bytes" is waiting for it
      Then its connection is closed, so that it connects again and starts from the current state

    Scenario: There are too many browsers
      Given "daemon.web.max_connections" browser pages are connected
      When one more connects
      Then it is refused until another one goes
