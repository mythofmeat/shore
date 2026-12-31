Feature: The prompt cache
  A model is sent the whole thread with every message. A provider can keep it in
  a prompt cache, and charges far less to read it from there than to take it in
  again, as long as what is sent begins exactly as it did before. The cache is
  warm until its time runs out, and then it is cold.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: Shore repeats what the cache holds word for word

    Scenario: Another message is sent while the cache is warm
      Given ada has just answered in "Garden"
      When the user sends another message in the thread
      Then the model is sent what it was sent before, word for word, and then what is new
      And what it was sent before is read from the cache

    Scenario: The model is called again after a tool was used
      Given ada has used a tool while answering the user
      When the model is sent the tool's result
      Then all that the last call wrote to the cache is read from it

    Scenario: A reply is regenerated while the cache is warm
      Given ada has just answered in "Garden"
      When the user regenerates the reply
      Then the request is read from the cache, and nothing is written to it again

  Rule: Shore marks what is to be cached where the provider asks for that

    Scenario: Where the marks go
      Given ada's model is on Anthropic's API
      When the user sends a message in "Garden"
      Then the end of the system prompt and the end of the latest turns are marked to be cached
      And there are never more than four marks

    Scenario Outline: How long the cache is asked to last
      Given ada's model is <model>
      And its cache_ttl is <cache_ttl>
      When ada replies
      Then the cache is asked to last <time>

      Examples:
        | model                          | cache_ttl | time         |
        | on Anthropic's API             | not set   | an hour      |
        | on Anthropic's API             | "5m"      | five minutes |
        | on a Claude subscription       | "1h"      | an hour      |
        | a Claude model through NanoGPT | "1h"      | an hour      |

    Scenario Outline: The log says when nothing is marked
      Given ada's model is <model>
      And its cache_ttl is <cache_ttl>
      When ada replies
      Then nothing is marked to be cached
      And the log warns that <warning>

      Examples:
        | model                          | cache_ttl | warning                             |
        | a Claude model through NanoGPT | not set   | every message is paid for in full   |
        | on Anthropic's API             | ""        | every message is paid for in full   |
        | on OpenAI's API                | "1h"      | the cache_ttl can't have any effect |

  Rule: For Claude models paid for by the call, a cache that is lost for no reason is reported

    Background:
      Given ada's model is a Claude model on Anthropic's API

    Scenario: The provider takes in again what it had in its cache
      Given ada's last reply read 50,000 tokens from the cache, which is still warm
      When the next reply reads fewer tokens from the cache and writes the rest to it again
      Then the call is listed by "shore usage anomalies" with the tokens it read and wrote

    Scenario Outline: A cold start for a reason is not reported
      Given ada's cache was warm at its last reply
      When ada replies after <event>
      Then "shore usage anomalies" doesn't list the call

      Examples:
        | event                                                  |
        | the user has given it another model                    |
        | the user has switched thinking on or off               |
        | the tools it has were changed                          |
        | the thread was compacted                               |
        | the cache's time has run out, and nothing kept it warm |

    Scenario: A cache that pings were to keep warm has gone cold
      Given ada's cache was to be kept warm for the next three hours
      When ada replies within that time and finds the cache cold
      Then the call is listed by "shore usage anomalies" as a miss of the keepalive

    Scenario Outline: How far back the list of these calls goes
      When the user runs "<command>"
      Then the command lists the ones since <start>

      Examples:
        | command                            | start      |
        | shore usage anomalies              | 7 days ago |
        | shore usage anomalies --last today | midnight   |

    Scenario: The state of the caches is shown with the usage
      Given ada's cache is cold, and a cache was lost for no reason twice in the last 7 days
      When the user runs "shore usage"
      Then the command says that ada's cache is cold, and that there were 2 anomalies

    Scenario Outline: A cache counts as warm only for as long as it was asked to last
      Given ada's last reply read from its cache, which was asked to last <time>
      When the user runs "shore usage" <later> after that reply
      Then the command says that ada's cache is <state>

      Examples:
        | time         | later      | state |
        | five minutes | 4 minutes  | warm  |
        | five minutes | 10 minutes | cold  |
        | an hour      | 10 minutes | warm  |

    Scenario: How well the cache served over a period
      When the user runs "shore usage cache --last week"
      Then the command shows how many of the week's calls found the cache warm and how many cold
      And it shows the tokens they read from the cache and wrote to it

  Rule: The user can have it logged how each call uses Anthropic's cache

    Background:
      Given daemon.cache_forensics is true
      And ada's model is on Anthropic's API

    Scenario Outline: What the log holds about a call
      When <a call is made>
      Then "cache_forensics.jsonl" in the cache folder gains a line for the call
      And the line has where the marks were placed and the tokens read and written

      Examples:
        | a call is made                |
        | ada replies                   |
        | a ping keeps ada's cache warm |
        | a thread gets its title       |
        | a thread is compacted         |

    Scenario: A cache is lost for no reason while its use is logged
      When ada replies and its cache is lost for no reason
      Then a desktop notification on the daemon's machine names ada and the tokens read and written
