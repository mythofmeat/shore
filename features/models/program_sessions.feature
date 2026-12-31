Feature: Threads on Claude Code and agy
  Claude Code and agy each hold a thread in a session of their own, so that Shore
  need only hand them what is new. Shore's copy of the thread is the one that
  counts: when it has changed, the session goes back or is replaced.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: A thread goes on in its session

    Scenario Outline: A new message goes to the session that the thread has
      Given ada has replied in "Garden" on <provider>
      When the user sends "Hello" in the thread "Garden"
      Then <program> is given only "Hello", and the model has the whole thread

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

    Scenario Outline: A session outlasts a restart
      Given ada has replied in "Garden" on <provider>, and the daemon has restarted since
      When the user sends a message in the thread "Garden"
      Then the thread goes on in the session that it had

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario Outline: The user answers in a thread that a wake opened
      Given a wake of ada's on <provider> has opened a thread
      When the user sends a message in that thread
      Then the thread goes on in the session of the wake

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario Outline: A thread comes from another provider
      Given "Garden" was written with a model on another provider
      And ada's model is now on <provider>
      When the user sends a message in the thread "Garden"
      Then <program> starts a session that has all the earlier messages

      Examples:
        | provider     | program     |
        | claude_agent | Claude Code |
        | agy          | agy         |

  Rule: The model is sent the thread as it now stands

    Scenario Outline: The end of a thread on Claude Code or agy is written again
      Given ada has replied to two messages in "Garden" on <provider>
      When the user <does something>
      Then the thread goes on from its session as it was before the second message
      And the model is sent nothing of what was replaced

      Examples:
        | provider     | does something                                     |
        | claude_agent | regenerates the second reply                       |
        | claude_agent | edits the second message and has it answered again |
        | agy          | regenerates the second reply                       |
        | agy          | edits the second message and has it answered again |

    Scenario Outline: A message further back has been edited
      Given ada has replied in "Garden" on <provider>, and the user has edited an earlier message since
      When the user sends a message in the thread "Garden"
      Then the model is sent the earlier message as it now reads

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario Outline: The prompt or the tools of a thread have changed
      Given ada has replied in "Garden" on <provider>, and <change> since
      When the user sends a message in the thread "Garden"
      Then <outcome>

      Examples:
        | provider     | change                        | outcome                                                    |
        | claude_agent | its tools have changed        | the thread goes on in the session that it had              |
        | claude_agent | the system prompt has changed | the thread goes on in the session that it had              |
        | agy          | its tools have changed        | agy starts a new session that has all the earlier messages |
        | agy          | the system prompt has changed | agy starts a new session that has all the earlier messages |

    Scenario: A reply on agy that failed is written again
      Given ada has replied in "Garden" on agy, and its next reply has failed partway
      When the user regenerates the failed reply
      Then the thread goes on from its session as it was before that reply

    Scenario Outline: The user writes again after stopping a command on Claude Code or agy
      Given the user stopped a reply of ada's in "Garden" on <provider> while a command was running
      When the user sends a message in the thread "Garden"
      Then ada answers it, and the model is shown the command that was stopped

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

  Rule: A handover or a ping leaves no trace in the session

    Scenario Outline: A handover is written on Claude Code or agy
      Given ada has replied in "Garden" on <provider>
      When ada writes a handover for "Garden"
      Then it is written in a copy of the thread's session
      And the session itself has neither the request nor the handover

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario: A ping on Claude Code
      Given the prompt cache of "Garden" on claude_agent is kept warm
      When a ping is due
      Then it is sent in a copy of the thread's session, and the session itself has nothing of it
      And no tool is run, even if the model answers the ping with a call of one

  Rule: A thread whose session is lost goes on in another

    Scenario Outline: agy no longer has the session of a thread
      Given agy no longer has the session of "Garden", <copy>
      When the user sends a message in the thread "Garden"
      Then the thread goes on in <session>, and ada replies

      Examples:
        | copy                                                                  | session                                         |
        | but still has the copy that Shore had it make before the last message | that copy, which is given what came after it    |
        | nor any copy of it                                                    | a new session that has all the earlier messages |

    Scenario: Claude Code can't find the place to go on from
      Given the session of "Garden" on claude_agent no longer has ada's last reply in it
      When the user sends a message in the thread "Garden"
      Then the call fails, and Shore forgets the session
      And the next try starts a new session that has the whole thread

  Rule: A session is deleted when nothing needs it any more

    Scenario Outline: The thread of a session is archived or compacted
      Given ada has replied in "Garden" on Claude Code or agy
      When the user <does something>
      Then Shore forgets the sessions of the thread

      Examples:
        | does something    |
        | archives "Garden" |
        | compacts "Garden" |

    Scenario Outline: Old sessions are cleaned up once a day
      Given a session of <program> that <state>
      When Shore does its daily clean-up
      Then the session is deleted

      Examples:
        | program     | state                                  |
        | Claude Code | went out of use more than 24 hours ago |
        | agy         | nothing has used for 30 days           |
